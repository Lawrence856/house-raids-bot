import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export class ReminderState {
    constructor(file = 'data/reminders.json') {
        this.file = file;
        mkdirSync(dirname(file), { recursive: true });
        let data = { chats: [], sent: {} };
        try {
            data = JSON.parse(readFileSync(file, 'utf8'));
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
        data.banned ??= [];
        if (!Array.isArray(data.banned) || !data.banned.every(Number.isSafeInteger) ||
            !Array.isArray(data.chats) || !data.chats.every(Number.isSafeInteger) ||
            !data.sent || typeof data.sent !== 'object' || Array.isArray(data.sent) ||
            !Object.values(data.sent).every(Number.isFinite)) {
            throw new Error('Некорректный файл подписок');
        }
        this.sheets = new Map(Object.entries(data.sheets ?? {}).map(([id, sheet]) =>
            [Number(id), typeof sheet === 'string' ? { spreadsheetId: sheet } : sheet]));
        // Старые привязки сохраняют таблицу, но требуют выбора вкладки.
        this.banned = new Set(data.banned);
        this.menuAdmins = new Set(data.menuAdmins ?? []);
        this.chats = new Set(data.chats.filter(id => this.sheets.get(id)?.title && !this.banned.has(id)));
        this.sent = new Map(Object.entries(data.sent));
    }

    save(chats = this.chats, sheets = this.sheets, banned = this.banned) {
        const json = JSON.stringify({
            menuAdmins: [...this.menuAdmins],
            chats: [...chats], banned: [...banned], sheets: Object.fromEntries(sheets), sent: Object.fromEntries(this.sent),
        });
        writeFileSync(this.file + '.tmp', json, { mode: 0o600 });
        renameSync(this.file + '.tmp', this.file);
        this.chats = chats;
        this.sheets = sheets;
        this.banned = banned;
    }

    setBanned(id, enabled) {
        const chats = new Set(this.chats);
        const banned = new Set(this.banned);
        if (enabled) {
            chats.delete(id);
            banned.add(id);
        } else {
            banned.delete(id);
        }
        this.save(chats, this.sheets, banned);
    }

    subscribe(id, enabled, sheet = this.sheets.get(id)) {
        if (this.banned.has(id)) return false;
        if (enabled && !sheet?.title) throw new Error('Вкладка не выбрана');
        if (this.chats.has(id) === enabled && sheet === this.sheets.get(id)) return false;
        const sheets = new Map(this.sheets);
        if (sheet) sheets.set(id, sheet);
        const chats = new Set(this.chats);
        if (enabled) chats.add(id);
        else chats.delete(id);
        this.save(chats, sheets);
        return true;
    }

    prune(now) {
        const count = this.sent.size;
        for (const [key, expires] of this.sent) {
            if (expires <= now) this.sent.delete(key);
        }
        if (this.sent.size !== count) this.save();
    }
}
