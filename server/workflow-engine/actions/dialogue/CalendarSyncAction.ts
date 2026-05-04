import { getErrorMessage } from "../../../types/result"
import { google, calendar_v3 } from "googleapis";
import { JWT } from "google-auth-library";
import { z } from "zod";
import { logger } from "../../../infrastructure/logger";

const GoogleServiceAccountSchema = z.object({
  client_email: z.string().email(),
  private_key: z.string().min(1),
});

const JsonObjectSchema = z.record(z.unknown());

type SafeJsonParseResult =
  | { success: true; data: unknown }
  | { success: false; error: string };

function safeJsonParse(value: string): SafeJsonParseResult {
  try {
    return {
      success: true,
      data: JSON.parse(value),
    };
  } catch (error: unknown) {
    return {
      success: false,
      error: getErrorMessage(error),
    };
  }
}

const GoogleServiceAccountKeySchema = z.string().transform((value, ctx) => {
  const parsed = safeJsonParse(value);

  if (!parsed.success) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `Invalid GOOGLE_SERVICE_ACCOUNT_KEY JSON: ${parsed.error}`,
    });
    return z.NEVER;
  }

  return parsed.data;
}).pipe(JsonObjectSchema).pipe(GoogleServiceAccountSchema);

export interface CalendarSyncConfig {
  eventTitle: string;
  startDate: string | Date;
  endDate: string | Date;
  description?: string;
  attendeeEmail?: string;
}

export class CalendarSyncAction {
  private calendar: calendar_v3.Calendar | null = null;
  private auth?: JWT;

  constructor() {
    const keyFile = process.env["GOOGLE_SERVICE_ACCOUNT_KEY"];

    if (!keyFile) {
      logger.warn("GOOGLE_SERVICE_ACCOUNT_KEY environment variable not set. Calendar sync disabled.");
      return;
    }

    const parsedKey = GoogleServiceAccountKeySchema.safeParse(keyFile);
    if (!parsedKey.success) {
      logger.error("Error initializing Calendar API", parsedKey.error, {
        issues: parsedKey.error.issues.map((issue) => issue.message),
      });
      return;
    }

    this.auth = new JWT({
      email: parsedKey.data.client_email,
      key: parsedKey.data.private_key,
      scopes: ["https://www.googleapis.com/auth/calendar"],
    });

    this.calendar = google.calendar({ version: "v3", auth: this.auth });
  }

  async execute(config: CalendarSyncConfig, context: Record<string, unknown>): Promise<unknown> {
    try {
      if (!this.calendar) {
        logger.warn("Calendar API not initialized. Skipping calendar sync.");
        return {
          success: false,
          message: "Calendar API not configured",
        };
      }

      if (!this.auth) {
        logger.warn("Calendar auth not initialized. Skipping calendar sync.");
        return {
          success: false,
          message: "Calendar auth not configured",
        };
      }

      const eventTitle = this.interpolateText(config.eventTitle, context);
      const description = config.description ? this.interpolateText(config.description, context) : "";
      const startDate = this.parseDate(config.startDate, context);
      const endDate = this.parseDate(config.endDate, context);

      logger.info("Creating calendar event", {
        title: eventTitle,
        startDate,
        endDate,
      });

      const event = {
        summary: eventTitle,
        description,
        start: {
          dateTime: new Date(startDate).toISOString(),
          timeZone: "Europe/Paris",
        },
        end: {
          dateTime: new Date(endDate).toISOString(),
          timeZone: "Europe/Paris",
        },
        attendees: config.attendeeEmail ? [{ email: config.attendeeEmail }] : [],
      };

      const response = await this.calendar.events.insert({
        calendarId: "primary",
        requestBody: event,
      });

      logger.info("Calendar event created successfully", {
        eventId: response.data.id,
      });

      return {
        success: true,
        eventId: response.data.id,
        eventLink: response.data.htmlLink,
      };
    } catch (error: unknown) {
      logger.error("Error syncing to calendar", error);
      return {
        success: false,
        error: error instanceof Error ? getErrorMessage(error) : "Unknown error",
      };
    }
  }

  private interpolateText(text: string, context: Record<string, unknown>): string {
    return text.replace(/\{\{(\w+)\}\}/g, (match, key) => {
      return context[key] !== undefined ? String(context[key]) : match;
    });
  }

  private parseDate(dateValue: string | Date, context: Record<string, unknown>): Date {
    if (dateValue instanceof Date) {
      return dateValue;
    }

    if (typeof dateValue === "string" && dateValue.includes("{{")) {
      const interpolated = this.interpolateText(dateValue, context);
      return new Date(interpolated);
    }

    return new Date(dateValue);
  }
}

export default CalendarSyncAction;
