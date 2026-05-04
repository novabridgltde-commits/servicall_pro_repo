import { getErrorMessage } from "../../../types/result";
import { z } from "zod";
import GoogleDriveService from "../../../services/GoogleDriveService";
import { logger } from "../../infrastructure/logger";

const AppendRowResponseSchema = z.object({
  updates: z.object({
    updatedRange: z.string().optional(),
    updatedRows: z.number().optional(),
  }).optional(),
});

export interface SaveToDriveConfig {
  spreadsheetId: string;
  sheetName: string;
  row: (string | number | boolean | null)[];
}

/**
 * ✅ FIX CTO: SaveToDriveAction — instanciation lazy de GoogleDriveService.
 */
export class SaveToDriveAction {
  private _service: GoogleDriveService | null = null;

  constructor() {}

  private getService(): GoogleDriveService {
    if (!this._service) this._service = new GoogleDriveService();
    return this._service;
  }

  async execute(config: SaveToDriveConfig, context: Record<string, unknown>): Promise<unknown> {
    try {
      const { spreadsheetId, sheetName, row } = config;
      const interpolatedRow = row.map((cell) => this.interpolateText(String(cell), context));
      const response = await this.getService().appendRow(spreadsheetId, sheetName, interpolatedRow);
      const parsedResponse = AppendRowResponseSchema.safeParse(response);
      const updates = parsedResponse.success ? parsedResponse.data.updates : undefined;
      return { success: true, spreadsheetId, sheetName, updatedRange: updates?.updatedRange, updatedRows: updates?.updatedRows };
    } catch (error: unknown) {
      logger.error("Error in SaveToDriveAction", error);
      return { success: false, error: error instanceof Error ? getErrorMessage(error) : "Unknown error" };
    }
  }

  private interpolateText(text: string, context: Record<string, unknown>): string {
    return text.replace(/\{\{(\w+)\}\}/g, (_match, key) =>
      context[key] !== undefined ? String(context[key]) : _match
    );
  }
}

export default SaveToDriveAction;
