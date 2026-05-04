declare module '@opentelemetry/sdk-node' { export class NodeSDK { constructor(config?: unknown); start(): void; } }
declare module '@opentelemetry/auto-instrumentations-node' { export function getNodeAutoInstrumentations(config?: unknown): unknown[]; }
declare module '@opentelemetry/exporter-trace-otlp-http' { export class OTLPTraceExporter { constructor(config?: unknown); } }
declare module '@opentelemetry/resources' { export class Resource { static default(): unknown; constructor(attrs: unknown); } }
declare module '@opentelemetry/semantic-conventions' { export const SEMRESATTRS_SERVICE_NAME: string; export const SEMRESATTRS_SERVICE_VERSION: string; }
