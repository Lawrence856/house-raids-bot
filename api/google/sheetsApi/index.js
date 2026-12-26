import { sheetsClient } from '../clients.js';

const values = sheetsClient.spreadsheets.values;
const rangeFor = (title, cells) => `'${title.replaceAll("'", "''")}'!${cells}`;

export const sheetsApi = {
    async listTabs(spreadsheetId) {
        const { data } = await sheetsClient.spreadsheets.get({
            spreadsheetId, fields: 'sheets(properties(title,sheetType))',
        }, { timeout: 15000 });
        return (data.sheets ?? []).filter(s => s.properties.sheetType !== 'OBJECT')
            .map(s => s.properties.title);
    },

    async getSheetData({ spreadsheetId, title }) {
        const { data } = await values.get({
            spreadsheetId,
            range: rangeFor(title, 'A1:Z'),
            valueRenderOption: 'UNFORMATTED_VALUE',
            dateTimeRenderOption: 'SERIAL_NUMBER',
        }, { timeout: 15000 });
        const [headers = [], ...rows] = data.values ?? [];
        return { headers: headers.map(value => String(value).trim()), rows };
    },

    async checkCell({ spreadsheetId, title }, cell) {
        await values.update({
            spreadsheetId,
            range: rangeFor(title, cell),
            valueInputOption: 'RAW',
            requestBody: { values: [[true]] },
        }, { timeout: 15000 });
    },
};
