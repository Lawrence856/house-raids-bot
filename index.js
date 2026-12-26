import 'dotenv/config';
import { Bot } from 'grammy';
import { sheetsApi } from './api/google/sheetsApi/index.js';
import { serviceAccountEmail } from './api/google/clients.js';
import { HousesReminders } from './services/houses-reminders.js';
import { TelegramSender } from './services/telegram.js';
import { ReminderState } from './services/state.js';
import { registerCommands } from './services/commands.js';
import { syncMenu } from './services/menu.js';
import { CHECK_REMINDERS_INTERVAL } from './constants/index.js';

const timeZone = process.env.BOT_TIMEZONE || 'Europe/Moscow';
new Intl.DateTimeFormat('ru', { timeZone }); // Проверяем до запуска таймера.
process.env.TZ = timeZone;

const bot = new Bot(process.env.TELEGRAM_TOKEN);
const state = new ReminderState();
const reminders = new HousesReminders(sheetsApi, new TelegramSender(bot.api), state);
registerCommands(bot, reminders, state, process.env.ADMIN_IDS, serviceAccountEmail);
bot.catch(({ error }) => console.error('Ошибка команды', error.message));

function tick() {
    reminders.check().catch(error => console.error('Ошибка проверки', error.message));
}

bot.start({
    onStart() {
        syncMenu(bot.api, state, process.env.ADMIN_IDS)
            .then(() => console.log('Синхронизация меню завершена.'))
            .catch(error => console.error('Ошибка меню', error.message));
        console.log('Бот подключён к Telegram. Запускаю опрос обновлений.');
        tick();
        setInterval(tick, CHECK_REMINDERS_INTERVAL).unref();
    },
});
