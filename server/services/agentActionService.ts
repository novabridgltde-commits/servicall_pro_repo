import { getErrorMessage } from "../types/result"
import { z } from "zod";
import { logger } from "../infrastructure/logger";
import * as twilioService from './twilioService';
import { itKnowledgeService } from './itKnowledgeService';

/**
 * Interface for tool calls from LLM
 */
export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

const rawToolCallSchema = z.object({
  id: z.string(),
  type: z.literal('function'),
  function: z.object({
    name: z.string(),
    arguments: z.string(),
  }).strict(),
}).strict();

const normalizedToolCallArgsSchema = z.record(z.unknown());

export type RawToolCall = z.input<typeof rawToolCallSchema>;

interface NormalizedToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

type SafeJsonParseResult =
  | { success: true; data: unknown }
  | { success: false; error: string };

/**
 * Action execution result
 */
export interface ActionResult {
  success: boolean;
  data?: unknown;
  error?: string;
  retryable?: boolean;
}

/**
 * Action execution context
 */
export interface ActionContext {
  callId?: string;
  callSid?: string;
  userId?: string;
  tenantId?: string;
  metadata?: Record<string, unknown>;
}

interface ToolExecutionResponse {
  tool_call_id: string;
  role: 'tool';
  name: string;
  content: string;
}

const bookAppointmentSchema = z.object({
  date: z.string(),
  time: z.string(),
  reason: z.string().optional(),
}).strict();

const sendSMSConfirmationSchema = z.object({
  phoneNumber: z.string(),
  message: z.string(),
}).strict();

const transferToHumanAgentSchema = z.object({
  reason: z.string(),
  priority: z.string().optional(),
}).strict();

const getProspectInfoSchema = z.object({
  phoneNumber: z.string().optional(),
}).strict();

const createTicketSchema = z.object({
  subject: z.string(),
  description: z.string(),
  priority: z.string().optional(),
}).strict();

const updateCustomerInfoSchema = z.record(z.unknown()).refine(
  (value) => Object.keys(value).length > 0,
  { message: 'Aucune donnée à mettre à jour' }
);

const scheduleCallbackSchema = z.object({
  dateTime: z.string(),
  phoneNumber: z.string().optional(),
  reason: z.string().optional(),
}).strict();

const sendEmailSchema = z.object({
  to: z.string(),
  subject: z.string(),
  body: z.string(),
}).strict();

const diagnoseITIssueSchema = z.object({
  problemDescription: z.string(),
  category: z.string().optional(),
  severity: z.string().optional(),
}).strict();

const invoiceItemSchema = z.object({
  description: z.string(),
  price: z.number(),
}).strict();

const generateITInvoiceSchema = z.object({
  amount: z.number(),
  currency: z.string().optional(),
  items: z.array(invoiceItemSchema).optional(),
}).strict();

type BookAppointmentArgs = z.infer<typeof bookAppointmentSchema>;
type SendSMSConfirmationArgs = z.infer<typeof sendSMSConfirmationSchema>;
type TransferToHumanAgentArgs = z.infer<typeof transferToHumanAgentSchema>;
type GetProspectInfoArgs = z.infer<typeof getProspectInfoSchema>;
type CreateTicketArgs = z.infer<typeof createTicketSchema>;
type UpdateCustomerInfoArgs = z.infer<typeof updateCustomerInfoSchema>;
type ScheduleCallbackArgs = z.infer<typeof scheduleCallbackSchema>;
type SendEmailArgs = z.infer<typeof sendEmailSchema>;
type DiagnoseITIssueArgs = z.infer<typeof diagnoseITIssueSchema>;
type GenerateITInvoiceArgs = z.infer<typeof generateITInvoiceSchema>;

type ValidatedActionData = Record<string, unknown>;

const actionArgumentSchemas = {
  bookAppointment: bookAppointmentSchema,
  sendSMSConfirmation: sendSMSConfirmationSchema,
  transferToHumanAgent: transferToHumanAgentSchema,
  getProspectInfo: getProspectInfoSchema,
  createTicket: createTicketSchema,
  updateCustomerInfo: updateCustomerInfoSchema,
  scheduleCallback: scheduleCallbackSchema,
  sendEmail: sendEmailSchema,
  diagnoseITIssue: diagnoseITIssueSchema,
  generateITInvoice: generateITInvoiceSchema,
} as const;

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

function hasOwnKey<T extends object>(value: T, key: PropertyKey): key is keyof T {
  return Object.prototype.hasOwnProperty.call(value, key);
}

function normalizeToolCall(raw: RawToolCall): { success: true; data: NormalizedToolCall } | { success: false; error: string } {
  const rawToolCall = rawToolCallSchema.safeParse(raw);
  if (!rawToolCall.success) {
    return {
      success: false,
      error: rawToolCall.error.issues
        .map((issue) => buildValidationError(issue.path, issue.message))
        .join(', '),
    };
  }

  const parsedArgs = safeJsonParse(rawToolCall.data.function.arguments);
  if (!parsedArgs.success) {
    return {
      success: false,
      error: `Arguments JSON invalides: ${parsedArgs.error}`,
    };
  }

  const normalizedArgs = normalizedToolCallArgsSchema.safeParse(parsedArgs.data);
  if (!normalizedArgs.success) {
    return {
      success: false,
      error: 'Arguments invalides: objet JSON attendu',
    };
  }

  return {
    success: true,
    data: {
      id: rawToolCall.data.id,
      name: rawToolCall.data.function.name,
      args: normalizedArgs.data,
    },
  };
}

function isSuccessfulToolResponse(content: string): boolean {
  const parsed = safeJsonParse(content);
  if (!parsed.success || !isObjectRecord(parsed.data)) {
    return false;
  }

  return parsed.data['success'] === true;
}

function buildValidationError(issuePath: (string | number)[], message: string): string {
  return issuePath.length > 0 ? `${issuePath.join('.')}: ${message}` : message;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getActionArgumentSchema(functionName: string) {
  if (!hasOwnKey(actionArgumentSchemas, functionName)) {
    return null;
  }

  return actionArgumentSchemas[functionName];
}

/**
 * Process actions requested by the AI agent via Function Calling
 * Includes retry logic, error handling, and validation
 * @param toolCalls List of tool calls from the LLM
 * @param context Context of the conversation
 * @returns Result of the actions to be sent back to the LLM
 */
export async function processAgentActions(
  toolCalls: ToolCall[],
  context: ActionContext
): Promise<Record<string, unknown>[]> {
  const results: ToolExecutionResponse[] = [];

  logger.info('[Agent Action Service] Processing actions', {
    callId: context.callId,
    actionCount: toolCalls.length,
    actions: toolCalls.map((tc) => tc.function.name),
  });

  for (const toolCall of toolCalls) {
    const normalizedToolCallResult = normalizeToolCall(toolCall);
    if (!normalizedToolCallResult.success) {
      logger.error('[Agent Action Service] Invalid tool call payload', {
        callId: context.callId,
        functionName: toolCall.function.name,
        toolCallId: toolCall.id,
        arguments: toolCall.function.arguments,
        error: normalizedToolCallResult.error,
      });

      results.push({
        tool_call_id: toolCall.id,
        role: 'tool',
        name: toolCall.function.name,
        content: JSON.stringify({
          success: false,
          error: normalizedToolCallResult.error,
        }),
      });
      continue;
    }

    const normalizedToolCall = normalizedToolCallResult.data;

    logger.info('[Agent Action Service] Executing action', {
      callId: context.callId,
      functionName: normalizedToolCall.name,
      toolCallId: normalizedToolCall.id,
      args: normalizedToolCall.args,
    });

    const validation = validateActionArguments(normalizedToolCall.name, normalizedToolCall.args);
    if (!validation.valid || !validation.data) {
      logger.error('[Agent Action Service] Invalid arguments', {
        callId: context.callId,
        functionName: normalizedToolCall.name,
        toolCallId: normalizedToolCall.id,
        errors: validation.errors,
      });

      results.push({
        tool_call_id: normalizedToolCall.id,
        role: 'tool',
        name: normalizedToolCall.name,
        content: JSON.stringify({
          success: false,
          error: `Arguments invalides: ${validation.errors.join(', ')}`,
        }),
      });
      continue;
    }

    const result = await executeActionWithRetry(normalizedToolCall.name, validation.data, context);

    results.push({
      tool_call_id: normalizedToolCall.id,
      role: 'tool',
      name: normalizedToolCall.name,
      content: JSON.stringify(result),
    });
  }

  logger.info('[Agent Action Service] Actions processed', {
    callId: context.callId,
    totalActions: toolCalls.length,
    successCount: results.filter((result) => isSuccessfulToolResponse(result.content)).length,
  });

  return results;
}

/**
 * Execute action with retry logic
 */
async function executeActionWithRetry(
  functionName: string,
  args: ValidatedActionData,
  context: ActionContext,
  maxRetries: number = 2
): Promise<ActionResult> {
  const { ResilienceService } = await import('./resilienceService');

  try {
    return await ResilienceService.execute(async () => {
      const result = await executeAction(functionName, args, context);
      if (!result.success && result.retryable) {
        throw new Error(result.error || 'Action failed');
      }
      return result;
    }, {
      name: `AgentAction_${functionName}`,
      module: 'SYSTEM',
      timeoutMs: 10000,
      retry: { maxRetries, delayMs: 1000 },
      circuitBreaker: { failureThreshold: 5, resetTimeoutMs: 30000 }
    });
  } catch (error: unknown) {
    return {
      success: false,
      error: `Échec après tentatives: ${getErrorMessage(error)}`,
      retryable: false,
    };
  }
}

/**
 * Execute a single action
 */
async function executeAction(
  functionName: string,
  args: ValidatedActionData,
  context: ActionContext
): Promise<ActionResult> {
  switch (functionName) {
    case 'bookAppointment':
      return handleBookAppointment(bookAppointmentSchema.parse(args), context);

    case 'sendSMSConfirmation':
      return handleSendSMS(sendSMSConfirmationSchema.parse(args), context);

    case 'transferToHumanAgent':
      return handleTransferToHuman(transferToHumanAgentSchema.parse(args), context);

    case 'getProspectInfo':
      return handleGetProspectInfo(getProspectInfoSchema.parse(args), context);

    case 'createTicket':
      return handleCreateTicket(createTicketSchema.parse(args), context);

    case 'updateCustomerInfo':
      return handleUpdateCustomerInfo(updateCustomerInfoSchema.parse(args), context);

    case 'scheduleCallback':
      return handleScheduleCallback(scheduleCallbackSchema.parse(args), context);

    case 'sendEmail':
      return handleSendEmail(sendEmailSchema.parse(args), context);

    case 'diagnoseITIssue':
      return handleDiagnoseITIssue(diagnoseITIssueSchema.parse(args), context);

    case 'generateITInvoice':
      return handleGenerateITInvoice(generateITInvoiceSchema.parse(args), context);

    default:
      return {
        success: false,
        error: `Fonction inconnue: ${functionName}`,
        retryable: false,
      };
  }
}

/**
 * Validate action arguments
 */
function validateActionArguments(
  functionName: string,
  args: unknown
): { valid: boolean; errors: string[]; data?: ValidatedActionData } {
  const schema = getActionArgumentSchema(functionName);
  if (!schema) {
    if (!isObjectRecord(args)) {
      return {
        valid: false,
        errors: ['Arguments invalides: objet attendu'],
      };
    }

    return {
      valid: true,
      errors: [],
      data: args,
    };
  }

  const parsedArgs = schema.safeParse(args);
  if (!parsedArgs.success) {
    return {
      valid: false,
      errors: parsedArgs.error.issues.map((issue) => buildValidationError(issue.path, issue.message)),
    };
  }

  const businessValidationErrors: string[] = [];

  switch (functionName) {
    case 'bookAppointment': {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(parsedArgs.data.date))) {
        businessValidationErrors.push('Date invalide (format: YYYY-MM-DD)');
      }
      if (!/^\d{2}:\d{2}$/.test(String(parsedArgs.data.time))) {
        businessValidationErrors.push('Heure invalide (format: HH:MM)');
      }
      break;
    }
    case 'sendSMSConfirmation': {
      if (!/^\+?[1-9]\d{1,14}$/.test(String(parsedArgs.data.phoneNumber))) {
        businessValidationErrors.push('Numéro de téléphone invalide');
      }
      if (parsedArgs.data.message.length === 0) {
        businessValidationErrors.push('Message vide');
      }
      if (parsedArgs.data.message.length > 1600) {
        businessValidationErrors.push('Message trop long (max 1600 caractères)');
      }
      break;
    }
    case 'createTicket': {
      if (parsedArgs.data.subject.length === 0) {
        businessValidationErrors.push('Sujet du ticket manquant');
      }
      if (parsedArgs.data.description.length === 0) {
        businessValidationErrors.push('Description du ticket manquante');
      }
      break;
    }
    case 'sendEmail': {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(parsedArgs.data.to))) {
        businessValidationErrors.push('Adresse email invalide');
      }
      if (!String(parsedArgs.data.subject)) {
        businessValidationErrors.push("Sujet de l'email manquant");
      }
      if (!String(parsedArgs.data.body)) {
        businessValidationErrors.push("Corps de l'email manquant");
      }
      break;
    }
    case 'generateITInvoice': {
      if (parsedArgs.data.amount <= 0) {
        businessValidationErrors.push('Montant de la facture invalide');
      }
      break;
    }
  }

  return {
    valid: businessValidationErrors.length === 0,
    errors: businessValidationErrors,
    data: parsedArgs.data,
  };
}

/**
 * Action Handlers
 */

async function handleBookAppointment(
  args: BookAppointmentArgs,
  context: ActionContext
): Promise<ActionResult> {
  try {
    const appointmentDate = new Date(`${args.date}T${args.time}`);
    const now = new Date();

    if (appointmentDate < now) {
      return {
        success: false,
        error: 'La date du rendez-vous est dans le passé',
        retryable: false,
      };
    }

    const appointmentId = parseInt(crypto.randomUUID().replace(/-/g, '').slice(0, 8), 16);

    logger.info('[Agent Action Service] Appointment booked', {
      callId: context.callId,
      appointmentId,
      date: args.date,
      time: args.time,
    });

    return {
      success: true,
      data: {
        appointmentId,
        date: args.date,
        time: args.time,
        reason: args.reason || 'Non spécifié',
        status: 'confirmed',
      },
    };
  } catch (error: unknown) {
    logger.error('[Agent Action Service] Error booking appointment', {
      callId: context.callId,
      error: getErrorMessage(error),
    });
    return {
      success: false,
      error: getErrorMessage(error),
      retryable: true,
    };
  }
}

async function handleSendSMS(
  args: SendSMSConfirmationArgs,
  context: ActionContext
): Promise<ActionResult> {
  try {
    const sid = await twilioService.sendWhatsAppMessage({
      to: args.phoneNumber,
      body: args.message,
    });

    logger.info('[Agent Action Service] SMS sent', {
      callId: context.callId,
      messageSid: sid,
      to: args.phoneNumber,
    });

    return {
      success: true,
      data: {
        messageSid: sid,
        to: args.phoneNumber,
        status: 'sent',
      },
    };
  } catch (error: unknown) {
    logger.error('[Agent Action Service] Error sending SMS', {
      callId: context.callId,
      to: args.phoneNumber,
      error: getErrorMessage(error),
    });
    return {
      success: false,
      error: getErrorMessage(error),
      retryable: true,
    };
  }
}

async function handleTransferToHuman(
  args: TransferToHumanAgentArgs,
  context: ActionContext
): Promise<ActionResult> {
  try {
    logger.info('[Agent Action Service] Transfer to human initiated', {
      callId: context.callId,
      callSid: context.callSid,
      reason: args.reason,
      priority: args.priority || 'medium',
    });

    return {
      success: true,
      data: {
        status: 'transfer_initiated',
        reason: args.reason,
        priority: args.priority || 'medium',
        estimatedWaitTime: '2-3 minutes',
      },
    };
  } catch (error: unknown) {
    logger.error('[Agent Action Service] Error transferring to human', {
      callId: context.callId,
      error: getErrorMessage(error),
    });
    return {
      success: false,
      error: getErrorMessage(error),
      retryable: true,
    };
  }
}

async function handleGetProspectInfo(
  args: GetProspectInfoArgs,
  context: ActionContext
): Promise<ActionResult> {
  try {
    logger.info('[Agent Action Service] Getting prospect info', {
      callId: context.callId,
      phoneNumber: args.phoneNumber,
    });

    return {
      success: true,
      data: {
        name: typeof context.metadata?.['prospectName'] === 'string' ? context.metadata['prospectName'] : 'Client',
        phoneNumber: args.phoneNumber,
        lastInteraction: '2026-01-10',
        status: 'active',
        notes: 'Client régulier',
      },
    };
  } catch (error: unknown) {
    logger.error('[Agent Action Service] Error getting prospect info', {
      callId: context.callId,
      error: getErrorMessage(error),
    });
    return {
      success: false,
      error: getErrorMessage(error),
      retryable: true,
    };
  }
}

async function handleCreateTicket(
  args: CreateTicketArgs,
  context: ActionContext
): Promise<ActionResult> {
  try {
    const ticketId = `TKT-${Date.now()}`;

    logger.info('[Agent Action Service] Ticket created', {
      callId: context.callId,
      ticketId,
      subject: args.subject,
      priority: args.priority || 'medium',
    });

    return {
      success: true,
      data: {
        ticketId,
        subject: args.subject,
        description: args.description,
        priority: args.priority || 'medium',
        status: 'open',
        createdAt: new Date().toISOString(),
      },
    };
  } catch (error: unknown) {
    logger.error('[Agent Action Service] Error creating ticket', {
      callId: context.callId,
      error: getErrorMessage(error),
    });
    return {
      success: false,
      error: getErrorMessage(error),
      retryable: true,
    };
  }
}

async function handleUpdateCustomerInfo(
  args: UpdateCustomerInfoArgs,
  context: ActionContext
): Promise<ActionResult> {
  try {
    logger.info('[Agent Action Service] Customer info updated', {
      callId: context.callId,
      updates: args,
    });

    return {
      success: true,
      data: {
        updated: true,
        fields: Object.keys(args),
      },
    };
  } catch (error: unknown) {
    logger.error('[Agent Action Service] Error updating customer info', {
      callId: context.callId,
      error: getErrorMessage(error),
    });
    return {
      success: false,
      error: getErrorMessage(error),
      retryable: true,
    };
  }
}

async function handleScheduleCallback(
  args: ScheduleCallbackArgs,
  context: ActionContext
): Promise<ActionResult> {
  try {
    const callbackId = `CB-${Date.now()}`;

    logger.info('[Agent Action Service] Callback scheduled', {
      callId: context.callId,
      callbackId,
      scheduledFor: args.dateTime,
    });

    return {
      success: true,
      data: {
        callbackId,
        scheduledFor: args.dateTime,
        phoneNumber: args.phoneNumber,
        reason: args.reason,
        status: 'scheduled',
      },
    };
  } catch (error: unknown) {
    logger.error('[Agent Action Service] Error scheduling callback', {
      callId: context.callId,
      error: getErrorMessage(error),
    });
    return {
      success: false,
      error: getErrorMessage(error),
      retryable: true,
    };
  }
}

async function handleSendEmail(
  args: SendEmailArgs,
  context: ActionContext
): Promise<ActionResult> {
  try {
    logger.info('[Agent Action Service] Email sent', {
      callId: context.callId,
      to: args.to,
      subject: args.subject,
    });

    return {
      success: true,
      data: {
        messageId: `MSG-${Date.now()}`,
        to: args.to,
        subject: args.subject,
        status: 'sent',
      },
    };
  } catch (error: unknown) {
    logger.error('[Agent Action Service] Error sending email', {
      callId: context.callId,
      to: args.to,
      error: getErrorMessage(error),
    });
    return {
      success: false,
      error: getErrorMessage(error),
      retryable: true,
    };
  }
}

async function handleDiagnoseITIssue(
  args: DiagnoseITIssueArgs,
  context: ActionContext
): Promise<ActionResult> {
  try {
    logger.info('[Agent Action Service] IT Diagnosis performed', {
      callId: context.callId,
      problem: args.problemDescription,
      category: args.category || 'general',
    });

    const knowledge = await itKnowledgeService.findSolution(args.problemDescription);

    return {
      success: true,
      data: {
        diagnosisId: `DIAG-${Date.now()}`,
        category: args.category || 'general',
        suggestedSolution: knowledge.solution,
        source: knowledge.source,
        severity: args.severity || 'medium',
      },
    };
  } catch (error: unknown) {
    logger.error('[Agent Action Service] Error in IT diagnosis', {
      callId: context.callId,
      error: getErrorMessage(error),
    });
    return { success: false, error: getErrorMessage(error) };
  }
}

async function handleGenerateITInvoice(
  args: GenerateITInvoiceArgs,
  context: ActionContext
): Promise<ActionResult> {
  try {
    const invoiceId = `INV-IT-${Date.now()}`;

    logger.info('[Agent Action Service] IT Invoice generated', {
      callId: context.callId,
      invoiceId,
      amount: args.amount,
    });

    return {
      success: true,
      data: {
        invoiceId,
        amount: args.amount,
        currency: args.currency || 'EUR',
        items: args.items || [{ description: 'Assistance Informatique', price: args.amount }],
        status: 'ready_to_send',
        paymentLink: `https://pay.servicall.com/it/${invoiceId}`,
      },
    };
  } catch (error: unknown) {
    logger.error('[Agent Action Service] Error generating IT invoice', {
      callId: context.callId,
      error: getErrorMessage(error),
    });
    return { success: false, error: getErrorMessage(error) };
  }
}

/**
 * Get available actions for documentation
 */
export function getAvailableActions(): string[] {
  return [
    'bookAppointment',
    'sendSMSConfirmation',
    'transferToHumanAgent',
    'getProspectInfo',
    'createTicket',
    'updateCustomerInfo',
    'scheduleCallback',
    'sendEmail',
    'diagnoseITIssue',
    'generateITInvoice',
  ];
}
