import { google } from "googleapis";
import fs from "fs";

const CREDENTIALS = JSON.parse(fs.readFileSync("credentials.json")); // JSON сервисного аккаунта
export const serviceAccountEmail = CREDENTIALS.client_email;

// Авторизация Google API
const auth = new google.auth.GoogleAuth({
    credentials: CREDENTIALS,
    scopes: [
        'https://www.googleapis.com/auth/spreadsheets', // полный доступ для чтения и записи
        'https://www.googleapis.com/auth/drive.readonly', // если нужен доступ к Drive
    ],
});

export const sheetsClient = google.sheets({ version: "v4", auth })
