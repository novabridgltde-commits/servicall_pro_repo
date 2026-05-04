/**
 * AI PROVIDER PANEL — Configuration multi-provider IA par tenant
 *
 * Permet à l'admin/owner de :
 *   1. Saisir sa clé OpenAI (BYOK) et sa clé Claude (BYOK)
 *   2. Choisir le provider actif manuellement (ou activer le mode auto)
 *   3. Configurer les seuils du basculement automatique
 *   4. Voir en temps réel l'état de chaque provider
 */

import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Loader2, CheckCircle2, XCircle, Zap, RefreshCw } from "lucide-react";

type Provider = "openai" | "claude";

export function AIProviderPanel() {
  const utils = trpc.useUtils();

  // State clés BYOK
  const [openaiKey, setOpenaiKey] = useState("");
  const [claudeKey, setClaudeKey] = useState("");
  const [savingKey, setSavingKey] = useState<Provider | null>(null);

  // State failover
  const [mode, setMode] = useState<"manual" | "auto" | "disabled">("manual");
  const [threshold, setThreshold] = useState(3);
  const [windowSec, setWindowSec] = useState(60);
  const [cooldownSec, setCooldownSec] = useState(300);

  // Queries
  const { data: status, isLoading: statusLoading, refetch: refetchStatus } =
    trpc.aiProvider.getStatus.useQuery(undefined, {
      refetchInterval: 15_000, // refresh auto toutes les 15s
    });

  // Mutations
  const saveKeyMutation = trpc.byok.saveKey.useMutation({
    onSuccess: () => {
      utils.aiProvider.getStatus.invalidate();
    },
  });

  const testKeyMutation = trpc.byok.testKey.useMutation();

  const switchProviderMutation = trpc.aiProvider.switchProvider.useMutation({
    onSuccess: () => {
      utils.aiProvider.getStatus.invalidate();
    },
  });

  const saveFailoverMutation = trpc.aiProvider.saveFailoverConfig.useMutation({
    onSuccess: () => {
      utils.aiProvider.getStatus.invalidate();
    },
  });

  const resetCircuitsMutation = trpc.aiProvider.resetCircuits.useMutation({
    onSuccess: () => {
      utils.aiProvider.getStatus.invalidate();
    },
  });

  // Handlers
  const handleSaveKey = async (provider: Provider) => {
    const key = provider === "openai" ? openaiKey : claudeKey;
    if (!key.trim()) return;
    setSavingKey(provider);
    try {
      await saveKeyMutation.mutateAsync({ provider, key: key.trim() });
      if (provider === "openai") setOpenaiKey("");
      else setClaudeKey("");
    } finally {
      setSavingKey(null);
    }
  };

  const handleTestKey = async (provider: Provider) => {
    const key = provider === "openai" ? openaiKey : claudeKey;
    if (!key.trim()) return;
    await testKeyMutation.mutateAsync({ provider, key: key.trim() });
  };

  const handleSwitchProvider = (provider: Provider) => {
    switchProviderMutation.mutate({ provider });
  };

  const handleSaveFailover = () => {
    saveFailoverMutation.mutate({
      mode,
      autoThresholdErrors: threshold,
      autoWindowSeconds: windowSec,
      autoCooldownSeconds: cooldownSec,
    });
  };

  // Sync state from fetched config
  if (status?.failover && mode !== status.failover.mode) {
    setMode(status.failover.mode);
    setThreshold(status.failover.autoThresholdErrors);
    setWindowSec(status.failover.autoWindowSeconds);
    setCooldownSec(status.failover.autoCooldownSeconds);
  }

  const PROVIDERS: { id: Provider; label: string; keyPlaceholder: string; prefix: string }[] = [
    {
      id: "openai",
      label: "OpenAI",
      keyPlaceholder: "sk-...",
      prefix: "sk-",
    },
    {
      id: "claude",
      label: "Claude (Anthropic)",
      keyPlaceholder: "sk-ant-...",
      prefix: "sk-ant-",
    },
  ];

  return (
    <div className="space-y-6">
      {/* ── Statut des providers ───────────────────────────────────── */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Zap className="w-4 h-4" />
            Statut des providers IA
          </CardTitle>
        </CardHeader>
        <CardContent>
          {statusLoading ? (
            <Loader2 className="w-5 h-5 animate-spin" />
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {status?.providers.map((p) => (
                <div
                  key={p.provider}
                  className={`flex items-center justify-between p-3 rounded-lg border ${
                    p.isActive
                      ? "border-emerald-500 bg-emerald-50 dark:bg-emerald-950/20"
                      : "border-border"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {p.configured ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                    ) : (
                      <XCircle className="w-4 h-4 text-muted-foreground" />
                    )}
                    <div>
                      <div className="font-medium text-sm capitalize">
                        {p.provider === "claude" ? "Claude (Anthropic)" : "OpenAI"}
                      </div>
                      <div className="text-xs text-muted-foreground">{p.model}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {p.isActive && (
                      <Badge variant="default" className="text-xs">
                        Actif
                      </Badge>
                    )}
                    {!p.isActive && p.configured && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="text-xs h-7"
                        onClick={() => handleSwitchProvider(p.provider as Provider)}
                        disabled={switchProviderMutation.isPending}
                      >
                        Activer
                      </Button>
                    )}
                    {!p.configured && (
                      <Badge variant="secondary" className="text-xs">
                        Non configuré
                      </Badge>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="mt-3 flex justify-end">
            <Button
              size="sm"
              variant="ghost"
              className="text-xs"
              onClick={() => refetchStatus()}
            >
              <RefreshCw className="w-3 h-3 mr-1" />
              Rafraîchir
            </Button>
          </div>
        </CardContent>
      </Card>

      {/* ── Configuration des clés BYOK ───────────────────────────── */}
      {PROVIDERS.map(({ id, label, keyPlaceholder }) => (
        <Card key={id}>
          <CardHeader>
            <CardTitle className="text-base">
              Clé API {label}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex gap-2">
              <Input
                type="password"
                placeholder={keyPlaceholder}
                value={id === "openai" ? openaiKey : claudeKey}
                onChange={(e) =>
                  id === "openai"
                    ? setOpenaiKey(e.target.value)
                    : setClaudeKey(e.target.value)
                }
                className="font-mono text-sm"
                autoComplete="off"
              />
              <Button
                variant="outline"
                size="sm"
                onClick={() => handleTestKey(id)}
                disabled={
                  testKeyMutation.isPending ||
                  !(id === "openai" ? openaiKey : claudeKey).trim()
                }
              >
                {testKeyMutation.isPending ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  "Tester"
                )}
              </Button>
              <Button
                size="sm"
                onClick={() => handleSaveKey(id)}
                disabled={
                  savingKey === id ||
                  !(id === "openai" ? openaiKey : claudeKey).trim()
                }
              >
                {savingKey === id ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  "Sauvegarder"
                )}
              </Button>
            </div>

            {testKeyMutation.data && (
              <div
                className={`text-xs p-2 rounded ${
                  testKeyMutation.data.success
                    ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/20"
                    : "bg-red-50 text-red-700 dark:bg-red-950/20"
                }`}
              >
                {testKeyMutation.data.message}
              </div>
            )}

            <p className="text-xs text-muted-foreground">
              {id === "openai"
                ? "La clé OpenAI sera utilisée pour toutes les actions IA (scoring, sentiment, résumé, etc.)."
                : "La clé Claude sera utilisée comme provider secondaire ou primaire selon votre configuration."}
            </p>
          </CardContent>
        </Card>
      ))}

      {/* ── Configuration du basculement ──────────────────────────── */}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Basculement automatique</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <Label className="text-sm font-medium">Mode de basculement</Label>
              <p className="text-xs text-muted-foreground mt-0.5">
                Auto = bascule si le provider actif échoue trop souvent.
              </p>
            </div>
            <Select
              value={mode}
              onValueChange={(v) => setMode(v as typeof mode)}
            >
              <SelectTrigger className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="manual">Manuel</SelectItem>
                <SelectItem value="auto">Automatique</SelectItem>
                <SelectItem value="disabled">Désactivé</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {mode === "auto" && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t">
              <div className="space-y-1">
                <Label className="text-xs">Erreurs avant bascule</Label>
                <Input
                  type="number"
                  min={1}
                  max={20}
                  value={threshold}
                  onChange={(e) => setThreshold(Number(e.target.value))}
                  className="h-8 text-sm"
                />
                <p className="text-xs text-muted-foreground">
                  Nb d'échecs consécutifs déclenchant la bascule
                </p>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Fenêtre de comptage (s)</Label>
                <Input
                  type="number"
                  min={10}
                  max={600}
                  value={windowSec}
                  onChange={(e) => setWindowSec(Number(e.target.value))}
                  className="h-8 text-sm"
                />
                <p className="text-xs text-muted-foreground">
                  Durée sur laquelle les erreurs sont comptées
                </p>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Cooldown retour (s)</Label>
                <Input
                  type="number"
                  min={30}
                  max={3600}
                  value={cooldownSec}
                  onChange={(e) => setCooldownSec(Number(e.target.value))}
                  className="h-8 text-sm"
                />
                <p className="text-xs text-muted-foreground">
                  Délai avant retour automatique au provider primaire
                </p>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between pt-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => resetCircuitsMutation.mutate()}
              disabled={resetCircuitsMutation.isPending}
              className="text-xs"
            >
              {resetCircuitsMutation.isPending ? (
                <Loader2 className="w-3 h-3 mr-1 animate-spin" />
              ) : (
                <RefreshCw className="w-3 h-3 mr-1" />
              )}
              Réinitialiser les compteurs d'erreurs
            </Button>

            <Button
              size="sm"
              onClick={handleSaveFailover}
              disabled={saveFailoverMutation.isPending}
            >
              {saveFailoverMutation.isPending ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                "Sauvegarder la configuration"
              )}
            </Button>
          </div>

          {saveFailoverMutation.isSuccess && (
            <p className="text-xs text-emerald-600">
              ✓ Configuration sauvegardée
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
