import { google } from "googleapis";
import { JWT } from "google-auth-library";
import { logger } from "../infrastructure/logger";

/**
 * ✅ FIX CTO: GoogleDriveService — initialisation lazy.
 * Le constructeur ne throw PLUS si GOOGLE_SERVICE_ACCOUNT_KEY est absent.
 * L'auth est initialisée uniquement au premier appel effectif.
 */
export class GoogleDriveService {
  private _sheets: ReturnType<typeof google.sheets> | null = null;
  private _initialized = false;

  constructor() {
    // Constructeur intentionnellement vide — init lazy dans getSheets()
  }

  private getSheets(): ReturnType<typeof google.sheets> {
    if (this._initialized && this._sheets) return this._sheets;

    const keyFile = process.env['GOOGLE_SERVICE_ACCOUNT_KEY'];
    if (!keyFile) {
      throw new Error("GOOGLE_SERVICE_ACCOUNT_KEY not set — Google Drive/Sheets disabled");
    }

    const keyData = JSON.parse(keyFile);
    const auth = new JWT({
      email: keyData.client_email,
      key: keyData.private_key,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });

    this._sheets = google.sheets({ version: "v4", auth });
    this._initialized = true;
    return this._sheets;
  }

  async appendRow(spreadsheetId: string, sheetName: string, row: unknown[]): Promise<unknown> {
    try {
      const sheets = this.getSheets();
      const response = await sheets.spreadsheets.values.append({
        spreadsheetId,
        range: `${sheetName}!A:Z`,
        valueInputOption: "RAW",
        requestBody: { values: [row] },
      });
      logger.info(`Row appended to Google Sheet ${spreadsheetId}/${sheetName}`, {
        updatedRange: response.data.updates?.updatedRange,
      });
      return response.data;
    } catch (error: unknown) {
      logger.error(`Error appending row to Google Sheet ${spreadsheetId}/${sheetName}:`, error);
      throw error;
    }
  }

  async readSheet(spreadsheetId: string, range: string): Promise<unknown> {
    try {
      const sheets = this.getSheets();
      const response = await sheets.spreadsheets.values.get({ spreadsheetId, range });
      logger.info(`Data read from Google Sheet ${spreadsheetId}/${range}`);
      return response.data.values;
    } catch (error: unknown) {
      logger.error(`Error reading from Google Sheet ${spreadsheetId}/${range}:`, error);
      throw error;
    }
  }
}

export default GoogleDriveService;
