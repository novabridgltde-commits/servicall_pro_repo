import { getErrorMessage } from "../../types/result"
/**
 * AUTO-REPLY SERVICE — Messenger · Instagram · TikTok
 * ─────────────────────────────────────────────────────────────
 * Répond automatiquement aux messages et commentaires sur :
 *   - Facebook Messenger (messages privés)
 *   - Instagram DM + commentaires publics
 *   - TikTok commentaires
 *
 * FLUX :
 *  1. Meta / TikTok envoie un webhook
 *  2. Ce service détecte le type (message privé, commentaire)
 *  3. Génère une réponse IA contextualisée au métier du tenant
 *  4. Répond via l'API correspondante
 *  5. Sauvegarde en mémoire pour cohérence future
 */

import { z } from "zod";
import { invokeLLM } from "../../_core/llm";
import { AI_MODEL } from "../../_core/aiModels";
import { logger } from "../../infrastructure/logger";
import { getContactMemory, saveInteractionMemory } from "../aiMemoryService";
import { buildSystemPrompt } from "./aiPromptEngine";
import { decryptToken } from "../../routers/socialRouter";
import { createLinkedInService, createTwitterService } from "./linkedin-twitter-service";

// ─────────────────────────────
// Versions d'API externes (configurables via .env)
// ─────────────────────────────
const FB_GRAPH_VERSION = process.env['FACEBOOK_GRAPH_API_VERSION'] || 'v21.0';
const FB_GRAPH_BASE = `https://graph.facebook.com/${FB_GRAPH_VERSION}`;
const TIKTOK_API_VERSION = process.env['TIKTOK_API_VERSION'] || 'v2';
const TIKTOK_API_BASE = `https://open.tiktokapis.com/${TIKTOK_API_VERSION}`;

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

export type AutoReplyPlatform = "messenger" | "instagram_dm" | "instagram_comment" | "tiktok_comment" | "linkedin_comment" | "twitter_mention";

export interface IncomingPlatformMessage {
  platform: AutoReplyPlatform;
  senderId: string;
  senderName?: string;
  recipientId: string;
  messageId: string;
  text: string;
  timestamp: number;
  postId?: string;
  commentId?: string;
}

export interface AutoReplyResult {
  replied: boolean;
  response?: string;
  platform: AutoReplyPlatform;
  error?: string;
  simulated?: boolean;
}

const FALLBACK_REPLY_BY_PLATFORM: Record<AutoReplyPlatform, string> = {
  messenger: "Merci pour votre message ! Nous vous répondons rapidement.",
  instagram_dm: "Merci pour votre message ! Nous revenons vers vous rapidement.",
  instagram_comment: "Merci pour votre commentaire ! Nous revenons vers vous rapidement.",
  tiktok_comment: "Merci pour votre commentaire !",
  linkedin_comment: "Merci pour votre commentaire. Nous revenons vers vous rapidement.",
  twitter_mention: "Merci pour votre message. Nous revenons vers vous rapidement.",
};

const MAX_REPLY_LENGTH_BY_PLATFORM: Record<AutoReplyPlatform, number> = {
  messenger: 1000,
  instagram_dm: 1000,
  instagram_comment: 500,
  tiktok_comment: 150,
  linkedin_comment: 500,
  twitter_mention: 280,
};

const metaMessengerWebhookSchema = z.object({
  entry: z.array(
    z.object({
      messaging: z.array(
        z.object({
          sender: z.object({ id: z.string() }).passthrough(),
          recipient: z.object({ id: z.string() }).passthrough(),
          timestamp: z.number().optional(),
          message: z.object({
            mid: z.string().optional(),
            text: z.string().optional(),
            is_echo: z.boolean().optional(),
          }).passthrough(),
        }).passthrough()
      ),
    }).passthrough()
  ),
}).passthrough();

const instagramWebhookSchema = z.object({
  entry: z.array(
    z.object({
      id: z.string().optional(),
      messaging: z.array(
        z.object({
          sender: z.object({ id: z.string() }).passthrough(),
          recipient: z.object({ id: z.string() }).passthrough(),
          message: z.object({
            mid: z.string().optional(),
            text: z.string().optional(),
            is_echo: z.boolean().optional(),
          }).passthrough().optional(),
        }).passthrough()
      ).optional(),
      changes: z.array(
        z.object({
          field: z.string(),
          value: z.object({
            id: z.string().optional(),
            text: z.string().optional(),
            from: z.object({
              id: z.string().optional(),
              name: z.string().optional(),
            }).passthrough().optional(),
            media: z.object({
              id: z.string().optional(),
            }).passthrough().optional(),
          }).passthrough().optional(),
        }).passthrough()
      ).optional(),
    }).passthrough()
  ),
}).passthrough();

const tikTokCommentWebhookSchema = z.object({
  event: z.string(),
  data: z.object({
    user_id: z.string().optional(),
    display_name: z.string().optional(),
    video_owner_id: z.string().optional(),
    comment_id: z.string().optional(),
    video_id: z.string().optional(),
    text: z.string().optional(),
    create_time: z.number().optional(),
  }).passthrough(),
}).passthrough();

function getFallbackReply(platform: AutoReplyPlatform): string {
  return FALLBACK_REPLY_BY_PLATFORM[platform];
}

function sanitizeGeneratedReply(platform: AutoReplyPlatform, content: unknown): string {
  const fallback = getFallbackReply(platform);
  const rawText = typeof content === "string" ? content : "";
  const trimmed = rawText.replace(/\s+/g, " ").trim();

  if (!trimmed) {
    return fallback;
  }

  return trimmed.slice(0, MAX_REPLY_LENGTH_BY_PLATFORM[platform]);
}

// ─────────────────────────────────────────────
// Helpers : envoyer des réponses via Meta Graph API
// ─────────────────────────────────────────────

async function sendMessengerReply(
  recipientId: string,
  message: string,
  pageAccessToken: string
): Promise<boolean> {
  try {
    const res = await fetch(`${FB_GRAPH_BASE}/me/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${pageAccessToken}` },
      body: JSON.stringify({
        recipient: { id: recipientId },
        message: { text: message },
        messaging_type: "RESPONSE",
      }),
    });
    if (!res.ok) {
      const err = await res.text();
      logger.warn("[AutoReply] Messenger send failed", { err, status: res.status });
      return false;
    }
    logger.info("[AutoReply] Messenger reply sent", { recipientId });
    return true;
  } catch (err: unknown) {
    logger.error("[AutoReply] Messenger send exception", { err: getErrorMessage(err) });
    return false;
  }
}

async function sendInstagramDMReply(
  recipientId: string,
  message: string,
  pageAccessToken: string
): Promise<boolean> {
  try {
    const res = await fetch(`${FB_GRAPH_BASE}/me/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${pageAccessToken}` },
      body: JSON.stringify({
        recipient: { id: recipientId },
        message: { text: message },
      }),
    });
    const ok = res.ok;
    if (!ok) logger.warn("[AutoReply] Instagram DM failed", { status: res.status });
    return ok;
  } catch (err: unknown) {
    logger.error("[AutoReply] Instagram DM exception", { err: getErrorMessage(err) });
    return false;
  }
}

async function replyToInstagramComment(
  commentId: string,
  message: string,
  pageAccessToken: string
): Promise<boolean> {
  try {
    const res = await fetch(`${FB_GRAPH_BASE}/${commentId}/replies`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${pageAccessToken}` },
      body: JSON.stringify({ message }),
    });
    const ok = res.ok;
    if (!ok) logger.warn("[AutoReply] Instagram comment reply failed", { status: res.status, commentId });
    return ok;
  } catch (err: unknown) {
    logger.error("[AutoReply] Instagram comment reply exception", { err: getErrorMessage(err) });
    return false;
  }
}

async function replyToTikTokComment(
  videoId: string,
  commentId: string,
  message: string,
  accessToken: string
): Promise<boolean> {
  try {
    const res = await fetch(`${TIKTOK_API_BASE}/comment/reply/`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({
        video_id: videoId,
        parent_comment_id: commentId,
        text: message.slice(0, 150),
      }),
    });
    const ok = res.ok;
    if (!ok) logger.warn("[AutoReply] TikTok comment reply failed", { status: res.status });
    return ok;
  } catch (err: unknown) {
    logger.error("[AutoReply] TikTok reply exception", { err: getErrorMessage(err) });
    return false;
  }
}

// ─────────────────────────────────────────────
// Récupérer les credentials du tenant depuis la DB
// ─────────────────────────────────────────────

async function getTenantSocialToken(tenantId: number, platform: "facebook" | "instagram" | "tiktok"): Promise<string | null> {
  try {
    const { db } = await import("../../db");
    const { socialAccounts } = await import("../../../drizzle/schema-social");
    const { eq, and } = await import("drizzle-orm");

    const dbPlatform = platform === "instagram" ? "instagram" : platform;
    const [account] = await db
      .select()
      .from(socialAccounts)
      .where(and(eq(socialAccounts.tenantId, tenantId), eq(socialAccounts.platform, dbPlatform), eq(socialAccounts.isActive, true)))
      .limit(1);

    if (account?.accessToken) {
      return decryptToken(account.accessToken);
    }

    if (platform === "facebook" || platform === "instagram") {
      return process.env["FACEBOOK_ACCESS_TOKEN"] ?? null;
    }
    if (platform === "tiktok") {
      return process.env["TIKTOK_ACCESS_TOKEN"] ?? null;
    }
    return null;
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────
// Génération de la réponse IA
// ─────────────────────────────────────────────

async function generateAutoReply(
  message: IncomingPlatformMessage,
  tenantId: number,
  tenantName: string
): Promise<string> {
  const fallbackReply = getFallbackReply(message.platform);

  try {
    const memory = await getContactMemory(tenantId, message.senderId);

    const systemPrompt = await buildSystemPrompt(
      tenantId,
      tenantName,
      message.platform,
      memory.hasMemory ? memory.memoryPrompt : undefined
    );

    const response = await invokeLLM(tenantId, {
      model: AI_MODEL.DEFAULT,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: message.text },
      ],
      temperature: 0.7,
      max_tokens: message.platform.includes("comment") ? 150 : 300,
    });

    const text = response.choices[0]?.message?.content;
    return sanitizeGeneratedReply(message.platform, text);
  } catch (err: unknown) {
    logger.error("[AutoReply] LLM generation failed", {
      tenantId,
      platform: message.platform,
      err: getErrorMessage(err),
    });
    return fallbackReply;
  }
}

// ─────────────────────────────────────────────
// Point d'entrée principal
// ─────────────────────────────────────────────

export async function handleAutoReply(
  message: IncomingPlatformMessage,
  tenantId: number,
  tenantName: string
): Promise<AutoReplyResult> {
  try {
    const aiReply = await generateAutoReply(message, tenantId, tenantName);

    let replied = false;
    let simulated = false;

    switch (message.platform) {
      case "messenger": {
        const token = await getTenantSocialToken(tenantId, "facebook");
        if (token) {
          replied = await sendMessengerReply(message.senderId, aiReply, token);
        } else {
          logger.warn("[AutoReply] No Facebook token — simulating Messenger reply", { tenantId });
          simulated = true;
          replied = true;
        }
        break;
      }

      case "instagram_dm": {
        const token = await getTenantSocialToken(tenantId, "instagram");
        if (token) {
          replied = await sendInstagramDMReply(message.senderId, aiReply, token);
        } else {
          logger.warn("[AutoReply] No Instagram token — simulating DM reply", { tenantId });
          simulated = true;
          replied = true;
        }
        break;
      }

      case "instagram_comment": {
        const token = await getTenantSocialToken(tenantId, "instagram");
        if (token && message.commentId) {
          replied = await replyToInstagramComment(message.commentId, aiReply, token);
        } else {
          logger.warn("[AutoReply] No Instagram token or commentId — simulating", { tenantId });
          simulated = true;
          replied = true;
        }
        break;
      }

      case "tiktok_comment": {
        const token = await getTenantSocialToken(tenantId, "tiktok");
        if (token && message.postId && message.commentId) {
          replied = await replyToTikTokComment(message.postId, message.commentId, aiReply, token);
        } else {
          logger.warn("[AutoReply] No TikTok token — simulating comment reply", { tenantId });
          simulated = true;
          replied = true;
        }
        break;
      }

      case "linkedin_comment": {
        const linkedInService = createLinkedInService();
        if (message.commentId) {
          const result = await linkedInService.replyToComment(message.commentId, aiReply);
          replied = result.success;
          simulated = result.simulated ?? false;
          if (!result.success) {
            logger.warn("[AutoReply] LinkedIn comment reply failed", { tenantId, error: result.error });
          }
        } else {
          logger.warn("[AutoReply] No commentId for LinkedIn reply — simulating", { tenantId });
          simulated = true;
          replied = true;
        }
        break;
      }
      case "twitter_mention": {
        const twitterService = createTwitterService();
        if (message.messageId) {
          const result = await twitterService.replyToMention(message.messageId, aiReply);
          replied = result.success;
          simulated = result.simulated ?? false;
          if (!result.success) {
            logger.warn("[AutoReply] Twitter mention reply failed", { tenantId, error: result.error });
          }
        } else {
          logger.warn("[AutoReply] No messageId for Twitter reply — simulating", { tenantId });
          simulated = true;
          replied = true;
        }
        break;
      }
    }

    saveInteractionMemory({
      tenantId,
      contactIdentifier: message.senderId,
      contactName: message.senderName,
      channel: message.platform,
      manualSummary: `[${message.platform}] "${message.text.slice(0, 80)}" → "${aiReply.slice(0, 80)}"`,
      keyFacts: { platform: message.platform, autoReplied: true },
    }).catch((err: unknown) => logger.warn("[AutoReply] Memory save failed", { err: getErrorMessage(err) }));

    logger.info("[AutoReply] Completed", { platform: message.platform, replied, simulated, tenantId });

    return { replied, response: aiReply, platform: message.platform, simulated };
  } catch (err: unknown) {
    const errMsg = getErrorMessage(err);
    logger.error("[AutoReply] Failed", { err: errMsg, platform: message.platform, tenantId });
    return {
      replied: false,
      response: getFallbackReply(message.platform),
      platform: message.platform,
      error: errMsg,
    };
  }
}

// ─────────────────────────────────────────────
// Parsers webhook Meta (Messenger + Instagram)
// ─────────────────────────────────────────────

export function parseMetaMessengerWebhook(body: Record<string, unknown>): IncomingPlatformMessage | null {
  try {
    const parsedBody = metaMessengerWebhookSchema.parse(body);
    const entry = parsedBody.entry[0];
    const messaging = entry?.messaging[0];
    if (!messaging?.message || messaging.message.is_echo) {
      return null;
    }

    return {
      platform: "messenger",
      senderId: messaging.sender.id,
      recipientId: messaging.recipient.id,
      messageId: messaging.message.mid ?? `msg_${Date.now()}`,
      text: messaging.message.text ?? "",
      timestamp: messaging.timestamp ?? Date.now(),
    };
  } catch {
    return null;
  }
}

export function parseInstagramWebhook(body: Record<string, unknown>): IncomingPlatformMessage | null {
  try {
    const parsedBody = instagramWebhookSchema.parse(body);
    const entry = parsedBody.entry[0];
    const change = entry?.changes?.[0];

    if (change?.field === "messages") {
      const messaging = entry?.messaging?.[0];
      const message = messaging?.message;
      if (!messaging || !message || message.is_echo) {
        return null;
      }

      return {
        platform: "instagram_dm",
        senderId: messaging.sender.id,
        recipientId: messaging.recipient.id,
        messageId: message.mid ?? `ig_${Date.now()}`,
        text: message.text ?? "",
        timestamp: Date.now(),
      };
    }

    if (change?.field === "comments") {
      const value = change.value;
      return {
        platform: "instagram_comment",
        senderId: value?.from?.id ?? "unknown",
        senderName: value?.from?.name,
        recipientId: entry?.id ?? "",
        messageId: value?.id ?? `igc_${Date.now()}`,
        commentId: value?.id,
        postId: value?.media?.id,
        text: value?.text ?? "",
        timestamp: Date.now(),
      };
    }

    return null;
  } catch {
    return null;
  }
}

export function parseTikTokCommentWebhook(body: Record<string, unknown>): IncomingPlatformMessage | null {
  try {
    const parsedBody = tikTokCommentWebhookSchema.parse(body);
    if (parsedBody.event !== "comment.create") {
      return null;
    }

    return {
      platform: "tiktok_comment",
      senderId: parsedBody.data.user_id ?? "unknown",
      senderName: parsedBody.data.display_name,
      recipientId: parsedBody.data.video_owner_id ?? "",
      messageId: parsedBody.data.comment_id ?? `tiktok_${Date.now()}`,
      commentId: parsedBody.data.comment_id,
      postId: parsedBody.data.video_id,
      text: parsedBody.data.text ?? "",
      timestamp: parsedBody.data.create_time ?? Math.floor(Date.now() / 1000),
    };
  } catch {
    return null;
  }
}
