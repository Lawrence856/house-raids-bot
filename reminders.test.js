import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { HousesReminders } from './services/houses-reminders.js';
import { ReminderState } from './services/state.js';
import { registerCommands } from './services/commands.js';

process.env.TZ = 'Europe/Moscow';
const now = Date.parse('2026-12-26T09:00:15Z');

function fixture(t) {
    const dir = mkdtempSync(join(tmpdir(), 'house-test-'));
    t.after(() => rmSync(dir, { recursive: true }));
    const state = new ReminderState(join(dir, 'data.json'));
    const data = {
        headers: ['Date', 'Time', 'Location', 'Format', '20', '5'],
        rows: [['26.12.2026', '12:20', 'Центр', '3', 'FALSE', 'FALSE']],
    };
    const calls = [];
    const sheets = {
        async getSheetData() { calls.push('read'); return data; },
        async checkCell(sheet, cell) { calls.push(cell); data.rows.at(-1)[cell.startsWith('E') ? 4 : 5] = 'TRUE'; },
    };
    const sender = { async send(id) { calls.push(id); } };
    const reminders = new HousesReminders(sheets, sender, state);
    return { state, reminders, calls, sheets, sender, data };
}

test('один запрос для двух чатов, перезапуск, подписка после отметки и второй срок', async t => {
    const { state, reminders, calls, sheets, sender } = fixture(t);
    state.subscribe(-1, true, { spreadsheetId: 'A', title: 'Дом' });
    state.subscribe(2, true, { spreadsheetId: 'A', title: 'Дом' });
    await Promise.all([reminders.check(now), reminders.check(now), reminders.getHouses({ spreadsheetId: 'A', title: 'Дом' })]);
    assert.deepEqual(calls, ['read', -1, 2, 'E2']);
    const restored = new ReminderState(state.file);
    assert.deepEqual([...restored.chats], [-1, 2]);
    restored.subscribe(3, true, { spreadsheetId: 'A', title: 'Дом' });
    const next = new HousesReminders(sheets, sender, restored);
    calls.length = 0;
    await next.check(now + 5000);
    assert.deepEqual(calls, ['read', 3]);
    restored.subscribe(-1, false);
    calls.length = 0;
    await next.check(now + 900000);
    assert.deepEqual(calls, ['read', 2, 3, 'F2']);
    assert.deepEqual([...new ReminderState(state.file).chats], [2, 3]);
});

test('повтор после сбоя только для недоставленного сообщения', async t => {
    const { state, reminders, calls, sender } = fixture(t);
    t.mock.method(console, 'error', () => {});
    state.subscribe(1, true, { spreadsheetId: 'A', title: 'Дом' });
    state.subscribe(2, true, { spreadsheetId: 'A', title: 'Дом' });
    let fail = true;
    sender.send = async id => {
        await Promise.resolve();
        calls.push(id);
        if (id === 2 && fail) throw new Error('offline');
    };
    await reminders.check(now);
    assert.deepEqual(calls, ['read', 1, 2]);
    fail = false;
    await reminders.check(now + 5000);
    assert.deepEqual(calls, ['read', 1, 2, 'read', 2, 'E2']);
});

test('пустые строки, неверные даты, русские заголовки и исходный номер строки', async t => {
    const { state, reminders, calls, data } = fixture(t);
    data.headers.splice(0, 3, 'Дата', 'Время', 'Лока');
    data.rows.unshift([], ['26.12.2026'], ['', '12:20'], ['31.02.2026', '12:20'], ['26.12.2026', '25:01']);
    state.subscribe(1, true, { spreadsheetId: 'A', title: 'Дом' });
    const houses = await reminders.getHouses({ spreadsheetId: 'A', title: 'Дом' });
    assert.equal(houses.length, 1);
    assert.equal(houses[0].location, 'Центр');
    await reminders.check(now);
    assert.deepEqual(calls, ['read', 'read', 1, 'E7']);
});

test('доступ к ID только в личке администратора, список домов не подписывает', async t => {
    const { state, reminders, calls } = fixture(t);
    const handlers = {};
    registerCommands({ use() {}, on() {}, command(name, fn) { handlers[name] = fn; } }, reminders, state, '7, 42');
    const ctx = { chat: { id: 123, type: 'private' }, from: { id: 4 }, reply: text => text };
    await reminders.check(now);
    assert.deepEqual(calls, []);
    state.subscribe(123, false, { spreadsheetId: 'A', title: 'Дом' });
    await handlers.houses_list(ctx);
    assert.equal(state.chats.size, 0);
    handlers.start(ctx);
    assert.equal(await handlers.get_register_chat_ids(ctx), 'Доступ запрещён.');
    ctx.from.id = 42;
    assert.match(await handlers.get_register_chat_ids(ctx), /123/);
    ctx.chat.type = 'group';
    assert.equal(await handlers.get_register_chat_ids(ctx), 'Доступ запрещён.');
    handlers.stop(ctx);
    assert.equal(state.chats.size, 0);
});

test('диалог подключения, повторная попытка, замена и возобновление после /stop', async t => {
    const { state, reminders, sheets, data } = fixture(t);
    const handlers = {};
    const register = (name, fn) => { handlers[name] = fn; };
    registerCommands({ use() {}, command: register, on: register }, reminders, state, '', 'bot@example.org');
    const ctx = { chat: { id: -10 }, from: { id: 8 }, reply: text => text };
    let mid = 0;
    ctx.reply = () => ({ message_id: ++mid });
    sheets.listTabs = async id => {
        if (id === 'denied') throw new Error('403');
        return ['Расписание', 'Пусто'];
    };
    const select = (user = 8, index = 0, message_id = mid) => handlers['callback_query:data']({
        ...ctx, from: { id: user }, callbackQuery: { data: 'tab:' + index, message: { message_id } },
        answerCallbackQuery() {}, editMessageText() {},
    });
    const send = (text, id = 8) => handlers['message:text']({ ...ctx, from: { id }, message: { text } });
    const link = 'https://docs.google.com/spreadsheets/d/abc-123_4/edit?usp=sharing#gid=1';
    handlers.start(ctx);
    await send(link, 9);
    await send('https://docs.google.com.example.org/spreadsheets/d/wrong/edit');
    assert.equal(state.sheets.size, 0);
    await send(link);
    await select(9);
    assert.equal(state.sheets.size, 0);
    await select();
    assert.equal(state.sheets.get(-10)?.spreadsheetId, 'abc-123_4');
    assert.ok(state.chats.has(-10));
    handlers.set_sheet(ctx);
    sheets.getSheetData = async ({ spreadsheetId: sheet }) => {
        if (sheet === 'denied') throw new Error('403');
        return data;
    };
    await send(link.replace('abc-123_4', 'denied'));
    assert.equal(state.sheets.get(-10)?.spreadsheetId, 'abc-123_4');
    await send(link.replace('abc-123_4', 'second'));
    await select();
    await handlers.set_tab(ctx);
    sheets.getSheetData = async ({ title }) => title === 'Пусто' ? { headers: [], rows: [] } : data;
    await select(8, 1);
    assert.equal(state.sheets.get(-10).title, 'Расписание');
    sheets.getSheetData = async () => data;
    await select(8, 1, mid - 1);
    handlers.stop(ctx);
    assert.deepEqual(new ReminderState(state.file).sheets.get(-10), { spreadsheetId: 'second', title: 'Пусто' });
    ctx.reply = text => text;
    assert.match(handlers.start(ctx), /запущен/);
    await send(link);
    assert.equal(state.sheets.get(-10).spreadsheetId, 'second');
});

test('независимые таблицы, чекбоксы и сбой чтения', async t => {
    const { state, reminders, sender, sheets, data } = fixture(t);
    t.mock.method(console, 'error', () => {});
    const sent = [], checked = [];
    for (const id of [1, 2, 3]) state.subscribe(id, true, { spreadsheetId: 'sheet' + id, title: 'Дом' });
    sheets.getSheetData = async ({ spreadsheetId: sheet }) => {
        if (sheet === 'sheet3') throw new Error('offline');
        const copy = structuredClone(data);
        copy.rows[0][2] = sheet;
        return copy;
    };
    sender.send = async (id, message) => sent.push([id, message.match(/sheet\d/)[0]]);
    sheets.checkCell = async ({ spreadsheetId: sheet }, cell) => checked.push([sheet, cell]);
    await reminders.check(now);
    assert.deepEqual(sent.sort(), [[1, 'sheet1'], [2, 'sheet2']]);
    assert.deepEqual(checked.sort(), [['sheet1', 'E2'], ['sheet2', 'E2']]);
});

test('ссылки из таблицы загружает Telegram, при ошибке остаётся текст', async t => {
    const { TelegramSender } = await import('./services/telegram.js');
    const fetchMock = t.mock.method(globalThis, 'fetch', async () => { throw new Error(); });
    const calls = [];
    const sender = new TelegramSender({
        async sendPhoto(id, url) { calls.push(url); throw new Error(); },
        async sendMessage(id, text) { calls.push(text); },
    });
    const url = 'https://example.org/photo.jpg';
    await sender.send(1, 'Слет', url);
    assert.equal(fetchMock.mock.callCount(), 0);
    assert.equal(calls[0], url);
    assert.ok(calls[1].includes('Слет') && calls[1].includes(url));
});

test('разные вкладки одной таблицы читаются и отмечаются независимо', async t => {
    const { state, reminders, sheets, sender, data } = fixture(t);
    const sent = [], checked = [];
    for (const id of [1, 2]) state.subscribe(id, true, { spreadsheetId: 'A', title: 'Дом ' + id });
    sheets.getSheetData = async ({ title }) => {
        const copy = structuredClone(data);
        copy.rows[0][2] = title;
        return copy;
    };
    sender.send = async (id, message) => sent.push([id, message.match(/Дом \d/)[0]]);
    sheets.checkCell = async ({ title }, cell) => checked.push([title, cell]);
    await reminders.check(now);
    assert.deepEqual(sent.sort(), [[1, 'Дом 1'], [2, 'Дом 2']]);
    assert.deepEqual(checked.sort(), [['Дом 1', 'E2'], ['Дом 2', 'E2']]);
});

test('даты и время Google Sheets без форматирования, включая полночь и чекбоксы', async t => {
    const { state, reminders, data, calls } = fixture(t);
    const sheet = { spreadsheetId: 'A', title: 'Дом' };
    state.subscribe(1, true, sheet);
    const day = (Date.UTC(2026, 11, 26) - Date.UTC(1899, 11, 30)) / 86400000;
    data.rows = [
        [day, (12 * 60 + 20) / 1440, 'Центр', 3, true, false],
        [day + 1, 0, 'Юг', 2, false, false],
    ];
    const houses = await reminders.getHouses(sheet);
    assert.deepEqual(houses.map(h => [h.date, h.time]), [['26.12.2026', '12:20'], ['27.12.2026', '00:00']]);
    await reminders.check(now);
    assert.deepEqual(calls, ['read', 'read', 1]);
    await reminders.check(now + 900000);
    assert.deepEqual(calls.slice(-3), ['read', 1, 'F2']);
});

test('дата остаётся в списке, но отсутствует в обоих оповещениях', async t => {
    const { state, reminders, sender } = fixture(t);
    state.subscribe(1, true, { spreadsheetId: 'A', title: 'Дом' });
    const messages = [];
    sender.send = async (_, text) => messages.push(text);
    await reminders.check(now);
    await reminders.check(now + 15 * 60000);
    assert.equal(messages.length, 2);
    for (const text of messages) {
        assert.doesNotMatch(text, /Дата|26 декабря/);
        assert.match(text, /Время: 12:20/);
        assert.match(text, /- Формат: 3x3/);
        assert.match(text, /- Локация: Центр/);
    }
    const handlers = {};
    registerCommands({ use() {}, on() {}, command(name, fn) { handlers[name] = fn; } }, reminders, state);
    const list = await handlers.houses_list({ chat: { id: 1 }, reply: text => text });
    assert.match(list, /Дата: 26-12 12:20/);
    assert.match(list, /Формат: 3x3$/);
});

test('готовый размер дома не дублируется в списке и уведомлениях', async t => {
    const { state, reminders, sender, data } = fixture(t);
    state.subscribe(1, true, { spreadsheetId: 'A', title: 'Дом' });
    data.rows[0][3] = '16x16';
    const handlers = {};
    registerCommands({ use() {}, on() {}, command(name, fn) { handlers[name] = fn; } }, reminders, state);
    const list = await handlers.houses_list({ chat: { id: 1 }, reply: text => text });
    assert.match(list, /Формат: 16x16$/);
    const messages = [];
    sender.send = async (_, text) => messages.push(text);
    await reminders.check(now);
    await reminders.check(now + 900000);
    assert.equal(messages.length, 2);
    for (const text of messages) assert.match(text, /Формат: 16x16$/m);
});

test('бан доступен только в личке администратора и сохраняется после перезапуска', async t => {
    const { state, reminders, calls } = fixture(t);
    const handlers = {};
    registerCommands({
        use(fn) { handlers.guard = fn; }, on() {},
        command(name, fn) { handlers[name] = fn; },
    }, reminders, state, '42');
    const id = -1001234567890;
    const ctx = { chat: { id: 42, type: 'private' }, from: { id: 42 }, match: String(id), reply: text => text };
    state.subscribe(id, true, { spreadsheetId: 'A', title: 'Дом' });
    assert.match(handlers.ban({ ...ctx, from: { id: 1 } }), /запрещён/);
    assert.match(handlers.ban({ ...ctx, chat: { type: 'group' } }), /запрещён/);
    assert.match(handlers.ban({ ...ctx, match: '42' }), /Нельзя/);
    assert.match(handlers.ban({ ...ctx, match: '123' }), /не найден/);
    assert.match(handlers.ban({ ...ctx, match: '' }), /Пример/);
    handlers.ban(ctx);
    const restored = new ReminderState(state.file);
    assert.ok(restored.banned.has(id));
    assert.equal(restored.subscribe(id, true), false);
    assert.ok(!restored.chats.has(id));
    handlers.guard({ chat: { id } }, () => assert.fail('команда пропущена'));
    await reminders.check(now);
    assert.deepEqual(calls, []);
    assert.match(await handlers.get_register_chat_ids(ctx), /Заблокированные чаты:\n-1001234567890/);
    handlers.unban(ctx);
    assert.equal(new ReminderState(state.file).banned.size, 0);
    assert.equal(state.chats.size, 0);
    assert.equal(handlers.guard({ chat: { id } }, () => state.subscribe(id, true)), true);
});

test('названия групп, имена пользователей и недоступные чаты', async t => {
    const { state, reminders } = fixture(t);
    const handlers = {};
    const api = { async getChat(id) {
        if (id === -1) return { title: 'Группа домов' };
        if (id === 2) return { first_name: 'Иван', last_name: 'Иванов' };
        throw new Error('Forbidden');
    } };
    registerCommands({ api, use() {}, on() {}, command(name, fn) { handlers[name] = fn; } }, reminders, state, '42');
    for (const id of [-1, 2, -3]) state.subscribe(id, true, { spreadsheetId: 'A', title: 'Дом' });
    state.setBanned(-1, true);
    const text = await handlers.get_register_chat_ids({ chat: { type: 'private' }, from: { id: 42 }, reply: value => value });
    assert.match(text, /Активные чаты:\n2 — Иван Иванов\n-3 — Название недоступно/);
    assert.match(text, /Заблокированные чаты:\n-1 — Группа домов/);
});

test('общее меню из 7 команд, личное из 10 и снятие прав', async t => {
    const { syncMenu } = await import('./services/menu.js');
    const { state } = fixture(t);
    const menus = new Map();
    const api = {
        setMyCommands(commands, { scope }) { menus.set(scope.chat_id ?? scope.type, commands.map(c => c.command)); },
        deleteMyCommands({ scope }) { menus.delete(scope.chat_id); },
    };
    await syncMenu(api, state, '42, -100');
    assert.deepEqual(menus.get('default'), ['start', 'stop', 'houses_list', 'set_sheet', 'set_tab', 'get_chat_id', 'help']);
    assert.deepEqual(menus.get(42), [...menus.get('default'), 'get_register_chat_ids', 'ban', 'unban']);
    assert.equal(menus.size, 2);
    await syncMenu(api, new ReminderState(state.file), '');
    assert.equal(menus.has(42), false);
});

test('тема /start сохраняется после настройки и перезапуска, повторный /start меняет её', async t => {
    const { state, sheets, reminders } = fixture(t);
    const handlers = {};
    const register = (name, fn) => { handlers[name] = fn; };
    const bot = { use() {}, command: register, on: register };
    registerCommands(bot, reminders, state);
    sheets.listTabs = async () => ['Дом'];
    const ctx = {
        chat: { id: -10 }, from: { id: 8 },
        message: { is_topic_message: true, message_thread_id: 33 },
        reply: () => ({ message_id: 91 }),
    };
    await handlers.start(ctx);
    ctx.message.text = 'https://docs.google.com/spreadsheets/d/abc/edit';
    await handlers['message:text'](ctx);
    await handlers['callback_query:data']({
        chat: ctx.chat, from: ctx.from, callbackQuery: { data: 'tab:0', message: { message_id: 91 } },
        answerCallbackQuery() {}, editMessageText() {},
    });
    const restored = new ReminderState(state.file);
    const topics = [];
    const next = new HousesReminders(sheets, { async send(id, text, photo, thread) { topics.push(thread); } }, restored);
    registerCommands(bot, next, restored);
    await next.check(now);
    ctx.message.message_thread_id = 44;
    await handlers.start(ctx);
    await next.check(now + 900000);
    assert.deepEqual(topics, [33, 44]);
    ctx.message.is_topic_message = false;
    await handlers.start(ctx);
    assert.equal(new ReminderState(state.file).sheets.get(-10).threadId, undefined);
});

test('текст, фото и сообщение при ошибке фото уходят в указанную тему', async () => {
    const { TelegramSender } = await import('./services/telegram.js');
    const topics = [];
    const sender = new TelegramSender({
        async sendMessage(id, text, options) { topics.push(options.message_thread_id); },
        async sendPhoto(id, url, options) { topics.push(options.message_thread_id); throw new Error('photo'); },
    });
    await sender.send(-10, 'текст', '', 33);
    await sender.send(-10, 'фото', 'https://example.org/photo.jpg', 33);
    await sender.send(5, 'личка');
    assert.deepEqual(topics, [33, 33, 33, undefined]);
});
