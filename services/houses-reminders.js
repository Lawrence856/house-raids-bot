import { displayHouseFormat } from './house-format.js';
import {
    FIVE_MINUTES_REMAINING, TWENTY_MINUTES_REMAINING,
    SHEET_HEAD_DATE_KEY, SHEET_HEAD_TIME_KEY, SHEET_HEAD_LOCATION_KEY,
    SHEET_HEAD_HOUSE_FORMAT_KEY, SHEET_HEAD_SCREEN_LINK_KEY, SHEET_HEAD_NOTE_KEY,
    SHEET_HEAD_TWENTY_KEY, SHEET_HEAD_FIVE_KEY,
} from '../constants/index.js';

const sheetKey = sheet => JSON.stringify([sheet.spreadsheetId, sheet.title]);

const alerts = [
    [TWENTY_MINUTES_REMAINING, SHEET_HEAD_TWENTY_KEY, '🏠'],
    [FIVE_MINUTES_REMAINING, SHEET_HEAD_FIVE_KEY, '🔥'],
];

// В Google Sheets целая часть — дни с 30.12.1899, дробная — время суток.
// UTC нужен только для календарного пересчёта без сдвига часового пояса.
function dateParts(value) {
    if (typeof value === 'number' && value > 0) {
        const day = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000);
        return [day.getUTCDate(), day.getUTCMonth() + 1, day.getUTCFullYear()];
    }
    const text = String(value ?? '').trim();
    return /^\d{1,2}\.\d{1,2}\.\d{4}$/.test(text) ? text.split('.').map(Number) : null;
}

function timeParts(value) {
    if (typeof value === 'number' && value >= 0 && value < 1) {
        const seconds = Math.round(value * 86400);
        return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
    }
    const text = String(value ?? '').trim();
    return /^\d{1,2}:\d{2}(:\d{2})?$/.test(text) ? text.split(':').map(Number) : null;
}

function parseRow(headers, row, index) {
    const raw = (name, legacy) => {
        const col = headers.indexOf(name);
        const position = col < 0 && legacy ? headers.indexOf(legacy) : col;
        return row[position];
    };
    const field = (name, legacy) => String(raw(name, legacy) ?? '').trim();
    const date = dateParts(raw(SHEET_HEAD_DATE_KEY, 'Дата'));
    const time = timeParts(raw(SHEET_HEAD_TIME_KEY, 'Время'));
    if (!date || !time) return null;

    const [day, month, year] = date;
    const [hour, minute, seconds = 0] = time;
    const when = new Date(year, month - 1, day, hour, minute);
    if (when.getFullYear() !== year || when.getMonth() !== month - 1 || when.getDate() !== day ||
        when.getHours() !== hour || when.getMinutes() !== minute || seconds > 59) return null;

    const pad = n => String(n).padStart(2, '0');
    return {
        when, date: `${pad(day)}.${pad(month)}.${year}`, time: `${pad(hour)}:${pad(minute)}`,
        location: field(SHEET_HEAD_LOCATION_KEY, 'Лока'), format: field(SHEET_HEAD_HOUSE_FORMAT_KEY, 'Формат'),
        screenshot: field(SHEET_HEAD_SCREEN_LINK_KEY, 'Ссылка на скрин'), note: field(SHEET_HEAD_NOTE_KEY, 'Примечание'),
        rowIndex: index + 2, field,
    };
}

function message(house, minutes, icon) {
    const { time, location, format, note } = house;
    return [
        `${icon}Через ${minutes} минут слет на дом!\n`,
        `- Локация: ${location}`,
        `- Время: ${time}`,
        `- Формат: ${displayHouseFormat(format)}`,
        ...(note ? [`- Примечание: ${note}`] : []),
    ].join('\n');
}

export class HousesReminders {
    constructor(sheets, sender, state) {
        this.sheets = sheets;
        this.sender = sender;
        this.state = state;
        this.reading = new Map();
        this.running = new Map();
    }

    listTabs(spreadsheetId) {
        return this.sheets.listTabs(spreadsheetId);
    }

    read(sheet) {
        const key = sheetKey(sheet);
        if (!this.reading.has(key)) {
            this.reading.set(key, this.sheets.getSheetData(sheet)
                .finally(() => this.reading.delete(key)));
        }
        return this.reading.get(key);
    }

    async getHouses(sheet) {
        const { headers, rows } = await this.read(sheet);
        if (!(headers.includes(SHEET_HEAD_DATE_KEY) || headers.includes('Дата')) ||
            !(headers.includes(SHEET_HEAD_TIME_KEY) || headers.includes('Время'))) {
            throw new Error('Нет столбцов даты и времени');
        }
        return rows.map((row, i) => parseRow(headers, row, i)).filter(Boolean);
    }

    async check(now = Date.now()) {
        this.state.prune(now);
        const sheets = new Map();
        for (const id of this.state.chats) {
            const sheet = this.state.sheets.get(id);
            sheets.set(sheetKey(sheet), sheet);
        }
        await Promise.all([...sheets].map(([key, sheet]) => {
            if (!this.running.has(key)) {
                this.running.set(key, this.run(sheet, now)
                    .catch(error => console.error('Ошибка чтения таблицы', error.message))
                    .finally(() => this.running.delete(key)));
            }
            return this.running.get(key);
        }));
    }

    async run(sheet, now) {
        const { headers, rows } = await this.read(sheet);
        const subscribed = id => this.state.chats.has(id) && sheetKey(this.state.sheets.get(id)) === sheetKey(sheet);
        const recipients = () => [...this.state.chats].filter(subscribed);
        for (const [index, row] of rows.entries()) {
            const house = parseRow(headers, row, index);
            if (!house) continue;
            const remaining = house.when.getTime() / 60000 - Math.floor(now / 60000);
            for (const [minutes, column, icon] of alerts) {
                if (remaining !== minutes) continue;
                // Чекбокс отражает общий результат. Доставку учитываем отдельно по чатам.
                const key = id => JSON.stringify([sheet.spreadsheetId, sheet.title, id, house.when, house.location, house.format, minutes]);
                const delivered = id => this.state.sent.has(key(id));
                for (const id of recipients()) {
                    if (!subscribed(id) || delivered(id)) continue;
                    try {
                        const { threadId } = this.state.sheets.get(id);
                        await this.sender.send(id, message(house, minutes, icon), house.screenshot, threadId);
                        this.state.sent.set(key(id), house.when.getTime());
                        this.state.save();
                    } catch (error) {
                        console.error('Ошибка доставки или сохранения', id, error.message);
                    }
                }
                const col = headers.indexOf(column);
                const active = recipients();
                if (col >= 0 && house.field(column).toUpperCase() !== 'TRUE' && active.length && active.every(delivered)) {
                    try {
                        await this.sheets.checkCell(sheet, String.fromCharCode(65 + col) + house.rowIndex);
                    } catch (error) {
                        console.error('Ошибка обновления чекбокса', error.message);
                    }
                }
            }
        }
    }
}
