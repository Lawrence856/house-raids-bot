export class TelegramSender {
    constructor(api) {
        this.api = api;
    }

    async send(chatId, message, imageUrl, threadId) {
        const options = threadId ? { message_thread_id: threadId } : {};
        if (!imageUrl) return this.api.sendMessage(chatId, message, options);

        try {
            const url = new URL(imageUrl);
            if (!['https:', 'http:'].includes(url.protocol)) throw new Error('Неверная ссылка');
            let photo = url.href;
            if (['disk.yandex.ru', 'yadi.sk'].includes(url.hostname)) {
                photo = await this._getYandexDownloadUrl(url.href);
            } else if (url.hostname === 'drive.google.com') {
                const id = url.pathname.match(/\/d\/([\w-]+)/)?.[1] || url.searchParams.get('id');
                if (id) photo = `https://drive.google.com/uc?export=view&id=${encodeURIComponent(id)}`;
            }

            // Ссылки из пользовательских таблиц загружает Telegram, а не сервер бота.
            await this.api.sendPhoto(chatId, photo, { ...options, caption: message });
        } catch {
            return this.api.sendMessage(chatId, message + '\nНе удалось загрузить скриншот: ' + imageUrl, options);
        }
    }

    async _getYandexDownloadUrl(publicUrl) {
        const apiUrl = new URL('https://cloud-api.yandex.net/v1/disk/public/resources/download');
        apiUrl.searchParams.set('public_key', publicUrl);
        const response = await fetch(apiUrl, { signal: AbortSignal.timeout(10000), redirect: 'error' });
        if (!response.ok) throw new Error(`Yandex API: ${response.status}`);
        const data = await response.json();
        if (!data.href) throw new Error('Нет ссылки на файл');
        return data.href;
    }
}
