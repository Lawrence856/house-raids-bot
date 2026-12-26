const common = [
    ['start', 'Включить уведомления'],
    ['stop', 'Остановить уведомления'],
    ['houses_list', 'Показать список слётов'],
    ['set_sheet', 'Подключить или сменить таблицу'],
    ['set_tab', 'Выбрать вкладку таблицы'],
    ['get_chat_id', 'Узнать ID чата'],
    ['help', 'Показать справку'],
].map(([command, description]) => ({ command, description }));

const extended = [
    ...common,
    { command: 'get_register_chat_ids', description: 'Активные и заблокированные чаты' },
    { command: 'ban', description: 'Заблокировать чат по ID' },
    { command: 'unban', description: 'Разблокировать чат по ID' },
];

export async function syncMenu(api, state, adminIds = '') {
    const admins = new Set(adminIds.split(',').map(s => s.trim())
        .filter(s => /^[1-9]\d*$/.test(s) && Number.isSafeInteger(Number(s))));
    await api.setMyCommands(common, { scope: { type: 'default' } });
    for (const id of new Set([...state.menuAdmins, ...admins])) {
        const scope = { type: 'chat', chat_id: Number(id) };
        try {
            if (admins.has(id)) {
                await api.setMyCommands(extended, { scope });
                state.menuAdmins.add(id);
            } else {
                await api.deleteMyCommands({ scope });
                state.menuAdmins.delete(id);
            }
        } catch (error) {
            console.error('Ошибка настройки личного меню', error.description || error.message);
        }
    }
    state.save();
}
