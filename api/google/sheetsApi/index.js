import {sheetsClient} from "../clients.js";

export const sheetsApi = {
    async getSheetData() {
        const res = await sheetsClient.spreadsheets.values.get({
            spreadsheetId: process.env.GOOGLE_SHEET_ID,
            range: "A1:Z", // диапазон
        });

        const rows = res.data.values.slice(1).map((rowData, index) => ({
            data: rowData,
            rowIndex: index + 2, // +2 потому что: 1 - заголовок, index начинается с 0
        }));

        return {
            headers: res.data.values[0] || [],
            rows,
        };
    },

    // Функция для обновления ячейки (добавьте в sheetsApi)
    async updateCell(range, value) {
        const request = {
            spreadsheetId: process.env.GOOGLE_SHEET_ID,
            range: range,
            valueInputOption: 'USER_ENTERED',
            resource: {
                values: [[value]]
            }
        };

        const response = await sheetsClient.spreadsheets.values.update(request);
        return response.data;
    },

    async getSheetNames() {
        try {
            const response = await sheetsClient.spreadsheets.get({
                spreadsheetId: process.env.GOOGLE_SHEET_ID,
            });

            const sheetNames = response.data.sheets.map(sheet => sheet.properties.title);
            return sheetNames;
        } catch (error) {
            console.error('Ошибка при получении имен листов:', error);
            return [];
        }
    }
}