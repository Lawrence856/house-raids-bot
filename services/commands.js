import { displayHouseFormat } from './house-format.js';

function parseSheetLink(text) {
    try {
        const url = new URL(text.trim());
        if (url.origin !== 'https://docs.google.com' || url.username || url.password) return;
        return url.pathname.match(/^\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]+)(?:\/|$)/)?.[1];
    } catch {
        return undefined;
    }
}

export function registerCommands(bot, reminders, state, adminIds = '', email) {
    const admins = new Set(adminIds.split(',').map(id => id.trim()).filter(Boolean));
    const pending = new Map();
    const isAdmin = ctx => ctx.chat.type === 'private' && admins.has(String(ctx.from?.id));

    bot.use((ctx, next) => {
        if (!state.banned.has(ctx.chat?.id)) return next();
        if (ctx.callbackQuery) return ctx.answerCallbackQuery({ text: 'Чат заблокирован.' });
    });
    const forceReply = { reply_markup: { force_reply: true } };

    function topic(ctx) {
        return ctx.message?.is_topic_message ? ctx.message.message_thread_id : undefined;
    }

    function prompt(ctx, action) {
        if (!ctx.from) return;
        pending.set(ctx.chat.id, { user: ctx.from.id, action, threadId: topic(ctx) });
        return ctx.reply([
            'Отправьте в ответ ссылку на Google Таблицу.',
            'Например, https://docs.google.com/spreadsheets/d/ID/edit',
            'После этого выберите вкладку со столбцами Date и Time (или Дата и Время).',
            `Предоставьте этому сервисному аккаунту права редактора для отметки уведомлений: ${email}`,
        ].join('\n'), forceReply);
    }

    function keyboard(tabs, page = 0) {
        const start = page * 10;
        const rows = tabs.slice(start, start + 10).map((text, i) =>
            [{ text, callback_data: 'tab:' + (start + i) }]);
        const nav = [];
        if (page > 0) nav.push({ text: '← Назад', callback_data: 'page:' + (page - 1) });
        if (start + 10 < tabs.length) nav.push({ text: 'Далее →', callback_data: 'page:' + (page + 1) });
        if (nav.length) rows.push(nav);
        return { inline_keyboard: rows };
    }

    async function chooseTab(ctx, spreadsheetId, action, threadId = topic(ctx)) {
        const request = { user: ctx.from.id, action, spreadsheetId, threadId };
        pending.set(ctx.chat.id, request);
        try {
            request.tabs = await reminders.listTabs(spreadsheetId);
            if (!request.tabs.length) throw new Error('Нет вкладок');
        } catch {
            return ctx.reply('Не удалось получить вкладки. Проверьте доступ и отправьте ссылку ещё раз.', forceReply);
        }
        const sent = await ctx.reply('Выберите вкладку с расписанием:', { reply_markup: keyboard(request.tabs) });
        request.messageId = sent.message_id;
    }

    bot.command('set_sheet', ctx => prompt(ctx, 'change'));
    bot.command('set_tab', ctx => {
        const sheet = state.sheets.get(ctx.chat.id);
        return sheet ? chooseTab(ctx, sheet.spreadsheetId, 'change') : prompt(ctx, 'change');
    });

    bot.command('start', ctx => {
        if (!state.sheets.has(ctx.chat.id)) return prompt(ctx, 'start');
        const sheet = state.sheets.get(ctx.chat.id);
        if (!sheet.title) return chooseTab(ctx, sheet.spreadsheetId, 'start');
        pending.delete(ctx.chat.id);
        const threadId = topic(ctx);
        if (sheet.threadId !== threadId) {
            state.subscribe(ctx.chat.id, true, { ...sheet, threadId });
            return ctx.reply(threadId ? 'Уведомления включены в этой теме.' : 'Уведомления включены в общем чате.');
        }
        const added = state.subscribe(ctx.chat.id, true);
        return ctx.reply(added ? 'Бот запущен!' : 'Бот уже запущен!');
    });

    bot.command('stop', ctx => {
        pending.delete(ctx.chat.id);
        state.subscribe(ctx.chat.id, false);
        return ctx.reply('Бот приостановлен!');
    });

    function showHouses(ctx, houses) {
        const lines = houses.map(({ date, time, location, format }, index) =>
            `${index + 1}) Дата: ${date.slice(0, 5).replace('.', '-')} ${time}, Локация: ${location}, Формат: ${displayHouseFormat(format)}`);
        return ctx.reply('Список слетов:\n\n' + (lines.join('\n') || 'Список пуст'));
    }

    bot.command('houses_list', async ctx => {
        const sheet = state.sheets.get(ctx.chat.id);
        if (!sheet) return prompt(ctx, 'list');
        if (!sheet.title) return chooseTab(ctx, sheet.spreadsheetId, 'list');
        let houses;
        try {
            houses = await reminders.getHouses(sheet);
        } catch {
            return ctx.reply('Проверьте доступ, выберите вкладку через /set_tab или замените таблицу через /set_sheet.');
        }
        return showHouses(ctx, houses);
    });

    bot.command('help', ctx => ctx.reply([
        'Включить бота: /start',
        'Подключить или сменить таблицу: /set_sheet',
        'Сменить вкладку: /set_tab',
        'Выключить бота: /stop',
        'Получить краткую информацию по слетам: /houses_list',
        'ID текущего чата: /get_chat_id',
        ...(isAdmin(ctx) ? ['/get_register_chat_ids — активные чаты', '/ban ID — заблокировать чат', '/unban ID — снять блокировку'] : []),
    ].join('\n')));

    bot.command('get_chat_id', ctx => ctx.reply(`ID чата - ${ctx.chat.id}`));
    async function chatLine(id) {
        let name;
        try {
            const chat = await bot.api.getChat(id);
            name = chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(' ')
                || (chat.username && '@' + chat.username);
        } catch {
            // Даже если бот удалён из группы, её ID нужен для управления блокировкой.
        }
        return `${id} — ${name?.replace(/\s+/g, ' ').trim() || 'Название недоступно'}`;
    }

    bot.command('get_register_chat_ids', async ctx => {
        if (!isAdmin(ctx)) return ctx.reply('Доступ запрещён.');
        const lines = [];
        for (const [heading, ids, empty] of [
            ['Активные чаты:', [...state.chats], 'Нет подписок'],
            ['Заблокированные чаты:', [...state.banned], 'Нет блокировок'],
        ]) {
            lines.push(heading);
            if (!ids.length) lines.push(empty);
            for (let i = 0; i < ids.length; i += 5) {
                lines.push(...await Promise.all(ids.slice(i, i + 5).map(chatLine)));
            }
        }
        lines.push('/ban ID — заблокировать', '/unban ID — разблокировать');
        let message = '';
        for (const line of lines) {
            if (message.length + line.length + 1 > 4096) {
                await ctx.reply(message);
                message = '';
            }
            message += (message ? '\n' : '') + line;
        }
        return ctx.reply(message);
    });

    for (const command of ['ban', 'unban']) {
        bot.command(command, ctx => {
            if (!isAdmin(ctx)) return ctx.reply('Доступ запрещён.');
            const arg = ctx.match.trim();
            const id = Number(arg);
            if (!/^-?[1-9]\d*$/.test(arg) || !Number.isSafeInteger(id)) {
                return ctx.reply(`Пример: /${command} -1001234567890`);
            }
            const ban = command === 'ban';
            if (ban && admins.has(arg)) return ctx.reply('Нельзя заблокировать личный чат администратора.');
            if (state.banned.has(id) === ban) {
                return ctx.reply(ban ? 'Чат уже заблокирован.' : 'Чат не заблокирован.');
            }
            if (ban && !state.chats.has(id)) return ctx.reply('Чат не найден среди активных подписок.');
            state.setBanned(id, ban);
            pending.delete(id);
            return ctx.reply(ban ? `Чат ${id} заблокирован.` : `Чат ${id} разблокирован. Для возобновления нужен /start в этом чате.`);
        });
    }

    bot.on('message:text', async ctx => {
        const id = ctx.chat.id;
        const request = pending.get(id);
        if (!request || request.user !== ctx.from?.id || ctx.message.text.startsWith('/')) return;
        const sheet = parseSheetLink(ctx.message.text);
        if (!sheet) return ctx.reply('Нужна ссылка вида https://docs.google.com/spreadsheets/d/ID/edit. Попробуйте ещё раз.', forceReply);
        if (topic(ctx) !== request.threadId) return;
        return chooseTab(ctx, sheet, request.action, request.threadId);
    });

    bot.on('callback_query:data', async ctx => {
        const id = ctx.chat?.id;
        const request = pending.get(id);
        const match = /^(tab|page):(\d+)$/.exec(ctx.callbackQuery.data);
        if (!match || !request?.messageId || request.messageId !== ctx.callbackQuery.message?.message_id) {
            return ctx.answerCallbackQuery({ text: 'Выбор устарел. Повторите команду.' });
        }
        if (request.user !== ctx.from.id) {
            return ctx.answerCallbackQuery({ text: 'Вкладку выбирает автор команды.' });
        }
        await ctx.answerCallbackQuery();
        const index = Number(match[2]);
        if (match[1] === 'page') {
            if (index * 10 >= request.tabs.length) return;
            return ctx.editMessageReplyMarkup({ reply_markup: keyboard(request.tabs, index) });
        }
        const title = request.tabs[index];
        if (!title) return;
        const sheet = { spreadsheetId: request.spreadsheetId, title };
        let houses;
        try {
            houses = await reminders.getHouses(sheet);
        } catch {
            return ctx.reply(`Не удалось прочитать «${title}». Проверьте доступ и столбцы Date и Time (или Дата и Время). Выберите вкладку ещё раз.`);
        }
        if (pending.get(id) !== request) return;
        const enabled = request.action === 'start' || state.chats.has(id);
        const threadId = request.action === 'start' ? request.threadId : state.sheets.get(id)?.threadId;
        if (threadId) sheet.threadId = threadId;
        state.subscribe(id, enabled, sheet);
        pending.delete(id);
        await ctx.editMessageText(`Выбрана вкладка «${title}». ${enabled ? 'Уведомления включены!' : 'Для уведомлений нажмите /start.'}`);
        if (request.action === 'list') return showHouses(ctx, houses);
    });
}
