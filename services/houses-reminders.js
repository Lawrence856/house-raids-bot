import dayjs from "dayjs";
import {
    FIVE_MINUTES_REMAINING,
    TWENTY_MINUTES_REMAINING,
    SHEET_HEAD_DATE_KEY,
    SHEET_HEAD_HOUSE_FORMAT_KEY,
    SHEET_HEAD_LOCATION_KEY,
    SHEET_HEAD_NOTE_KEY,
    SHEET_HEAD_TIME_KEY,
    CHECK_REMINDERS_INTERVAL,
    SHEET_HEAD_SCREEN_LINK_KEY,
    SHEET_HEAD_TWENTY_KEY,
    SHEET_HEAD_FIVE_KEY, RAIDS_SHEET_NAME
} from "../constants/index.js";
import {sheetsApi} from "../api/google/sheetsApi/index.js";
import { InputFile } from "grammy";

export class HousesReminders {
    constructor({ bot, chatId }) {
        this._bot = bot;
        this._chatId = chatId;
        this._checkRemindersIntervalId = null
        this._sheetsNames = sheetsApi.getSheetNames()
    }

    async _sendMessage(message, imageUrl) {
        if (!imageUrl) {
            return  this._bot.api.sendMessage(this._chatId, message)
        }

        let driveUrl = imageUrl;

        try {
            // Определяем тип ссылки
            if (this._isYandexDriveUrl(imageUrl)) {
                driveUrl = await this._getYandexDownloadUrl(imageUrl);
            } else {
                driveUrl = this._convertToGoogleDriveLink(imageUrl);
            }

            // Скачиваем изображение
            const response = await fetch(driveUrl);

            // Проверяем, что ответ успешный
            if (!response.ok) {
                throw new Error(`HTTP error! status: ${response.status}`);
            }

            // Получаем буфер
            const buffer = await response.arrayBuffer();

            // Определяем тип файла (по заголовкам или расширению)
            const contentType = response.headers.get('content-type');
            let extension = 'jpg';

            if (contentType?.includes('png')) extension = 'png';
            if (contentType?.includes('gif')) extension = 'gif';
            if (contentType?.includes('webp')) extension = 'webp';

            const image = new InputFile(new Uint8Array(buffer), `screenshot.${extension}`);

            await this._bot.api.sendPhoto(this._chatId, image, {
                caption:  message
            });
        } catch (error) {
            message += `\n- Ошибка: Не удалось загрузить скриншот слета`
            message += `\n- Ссылка на скриншот: ${driveUrl}`

            this._bot.api.sendMessage(this._chatId, message)
        }
    }

    _isYandexDriveUrl(url) {
        return url.includes('disk.yandex.ru') || url.includes('yadi.sk');
    }

    async _getYandexDownloadUrl(publicUrl) {
        const encodedUrl = encodeURIComponent(publicUrl);

        const apiUrl = `https://cloud-api.yandex.net/v1/disk/public/resources/download?public_key=${encodedUrl}`;

        const response = await fetch(apiUrl);

        if (!response.ok) {
            throw new Error(`Yandex API error: ${response.status}`);
        }

        const data = await response.json();

        if (!data.href) {
            throw new Error('Yandex API did not return download link');
        }

        return data.href; // временная ссылка
    }

    _convertToYandexDriveUrl(url) {
        if (!url || typeof url !== 'string') return '';

        const encodedUrl = encodeURIComponent(url);

        return `https://cloud-api.yandex.net/v1/disk/public/resources/download?public_key=${encodedUrl}`;
    }

    _convertToGoogleDriveLink(url) {
        if (!url && typeof url !== 'string') return ''

        const regex = /\/d\/([^/]+)\//;
        const match = url.match(regex);

        if (match && match[1]) {
            return `https://drive.google.com/uc?export=view&id=${match[1]}`;
        }

        return url;
    }

    _getColumnLetter(columnNumber) {
        let temp, letter = '';
        let num = columnNumber;

        while (num > 0) {
            temp = (num - 1) % 26;
            letter = String.fromCharCode(temp + 65) + letter;
            num = (num - temp - 1) / 26;
        }
        return letter;
    }

    async _updateCheckbox(rowIndex, columnLetter, value) {
        try {
            const range = `${RAIDS_SHEET_NAME}!${columnLetter}${rowIndex}`;
            await sheetsApi.updateCell(range, value ? 'TRUE' : 'FALSE');
        } catch (error) {
            console.error('Ошибка при обновлении чекбокса:', error);
        }
    }

    async _checkReminders() {
        const { headers, rows } = await sheetsApi.getSheetData();

        const twentyCheckboxIndex = headers.indexOf(SHEET_HEAD_TWENTY_KEY);
        const fiveCheckboxIndex = headers.indexOf(SHEET_HEAD_FIVE_KEY);

        const nowDate = dayjs();

        rows.forEach((row) => {
            const { data: rowData, rowIndex } = row

            const date = rowData[headers.indexOf(SHEET_HEAD_DATE_KEY)]
            const time = rowData[headers.indexOf(SHEET_HEAD_TIME_KEY)]
            const location = rowData[headers.indexOf(SHEET_HEAD_LOCATION_KEY)]
            const format = rowData[headers.indexOf(SHEET_HEAD_HOUSE_FORMAT_KEY)]
            const screenshot = rowData[headers.indexOf(SHEET_HEAD_SCREEN_LINK_KEY)]
            const note = rowData[headers.indexOf(SHEET_HEAD_NOTE_KEY)]
            const twentyCheckbox = rowData[headers.indexOf(SHEET_HEAD_TWENTY_KEY)]
            const fiveCheckbox = rowData[headers.indexOf(SHEET_HEAD_FIVE_KEY)]

            if (!date && time) return

            const [day, mouth, year] = date.split('.');

            const dayjsDate = dayjs(`${year}-${mouth}-${day} ${time}`);

            const dateMessage = `- ${SHEET_HEAD_DATE_KEY}: ${dayjsDate.format('DD MMMM')}`
            const timeMessage = `- ${SHEET_HEAD_TIME_KEY}: ${time}`
            const locationMessage = `- ${SHEET_HEAD_LOCATION_KEY}: ${location}`
            const houseFormatMessage = `- ${SHEET_HEAD_HOUSE_FORMAT_KEY}: ${format}x${format}`
            const noteMessage = `- ${SHEET_HEAD_NOTE_KEY}: ${note}`

            const isTwentyMinutesRemaining = nowDate.add(TWENTY_MINUTES_REMAINING, 'minute').isSame(dayjsDate, 'minute')
            const isFiveMinutesRemaining = nowDate.add(FIVE_MINUTES_REMAINING, 'minute').isSame(dayjsDate, 'minute')

            const isTwentyMinutesRemainHasBeenSent = twentyCheckbox === 'TRUE'
            const isFiveMinutesRemainHasBeenSent = fiveCheckbox === 'TRUE'

            const withNoteMessage = note ? [noteMessage] : []
            const message = [dateMessage, locationMessage, timeMessage, houseFormatMessage, ...withNoteMessage].join('\n')

            // Уведомление за 20 минут
            if (isTwentyMinutesRemaining && !isTwentyMinutesRemainHasBeenSent) {
                this._sendMessage(`🏠Через 20 минут слет на дом!\n\n${message}`,screenshot);

                if(~twentyCheckboxIndex) {
                    const twentyCheckboxColumn = this._getColumnLetter(twentyCheckboxIndex + 1);
                    this._updateCheckbox(rowIndex, twentyCheckboxColumn, true);
                }
            }

            // Уведомление за 5 минут
            if (isFiveMinutesRemaining && !isFiveMinutesRemainHasBeenSent) {
                this._sendMessage( `🔥Через 5 минут слет на дом!\n\n${message}`, screenshot);

                if(~fiveCheckboxIndex) {
                    const fiveCheckboxColumn = this._getColumnLetter(fiveCheckboxIndex + 1);
                    this._updateCheckbox(rowIndex, fiveCheckboxColumn, true);
                }
            }
        })
    }

    async getHouses() {
        const { headers, rows } = await sheetsApi.getSheetData();

        return rows.reduce((acc, row) => {
            const { data: rowData, rowIndex } = row

            const date = rowData[headers.indexOf(SHEET_HEAD_DATE_KEY)]
            const time = rowData[headers.indexOf(SHEET_HEAD_TIME_KEY)]
            const location = rowData[headers.indexOf(SHEET_HEAD_LOCATION_KEY)]
            const format = rowData[headers.indexOf(SHEET_HEAD_HOUSE_FORMAT_KEY)]

            if (date && time) {
                const [day, mouth, year] = date.split('.');

                const dayjsDate = dayjs(`${year}-${mouth}-${day} ${time}`);

                acc.push({
                    date: dayjsDate.format(),
                    location,
                    format
                })
            }

            return acc
        }, [])
    }

    startCheckReminders() {
        if(this._checkRemindersIntervalId) {
            this._sendMessage('Бот уже запущен!')
        } else {
            this._checkReminders()
            this._checkRemindersIntervalId = setInterval(() => this._checkReminders(), CHECK_REMINDERS_INTERVAL);
            this._sendMessage('Бот запущен!')
        }

    }

    stopCheckReminders() {
        clearInterval(this._checkRemindersIntervalId);
        this._sendMessage('Бот приостановлен!')
    }
}