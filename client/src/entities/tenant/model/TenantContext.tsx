
import { trpc } from "@/shared/lib/trpc";
import { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { useAuth } from '@/entities/user/model/useAuth';
import { useLocation } from 'wouter';
import * as Sentry from "@sentry/react";

interface TenantContextType {
  tenantId: number | null;
  setTenantId: (id: number | null) => void;
  isReady: boolean;
  requireTenantId: () => number;
}

const TenantContext = createContext<TenantContextType | undefined>(undefined);

export function TenantProvider({ children }: { children: ReactNode }) {
  const [tenantId, setTenantIdState] = useState<number | null>(null);
  const [isReady, setIsReady] = useState(false);
  const { user, isAuthenticated, loading } = useAuth();
  const [location, setLocation] = useLocation();

  // ✅ FIX V11.1 : staleTime réduit (5s) pour permettre une re-synchro rapide
  // après switchTenant. Avant, staleTime: Infinity empêchait toute mise à jour
  // sans rechargement complet, ce qui provoquait l'erreur "aucune société".
  const { data: backendTenant, isLoading: isTenantLoading } =
    trpc.core.auth.currentTenant.useQuery(undefined, {
      enabled: isAuthenticated && !!user,
      staleTime: 5_000,
      refetchOnWindowFocus: true,
      refetchOnMount: true,
    });

  useEffect(() => {
    if (loading || isTenantLoading) return;

    if (isAuthenticated && user) {
      Sentry.setUser({ id: String(user?.id), email: user?.email });

      if (backendTenant && backendTenant.tenantId > 0) {
        setTenantIdState(backendTenant.tenantId);
        Sentry.setTag("tenantId", String(backendTenant.tenantId));
        setIsReady(true);
      } else {
        // Pas de tenant actif -> redirection vers selection
        // ✅ FIX V11.1 : on ne redirige PAS si on est déjà sur /select-tenant
        // pour éviter une boucle de redirections.
        setTenantIdState(null);
        setIsReady(true);
        if (location !== '/select-tenant' && !location.startsWith('/login')) {
          setLocation('/select-tenant');
        }
      }
    } else {
      Sentry.setUser(null);
      setTenantIdState(null);
      setIsReady(true);
    }
  }, [user, isAuthenticated, loading, backendTenant, isTenantLoading, location, setLocation]);

  const setTenantId = (id: number | null) => {
    setTenantIdState(id);
    if (id !== null) {
      Sentry.setTag("tenantId", String(id));
    } else {
      Sentry.setTag("tenantId", null);
    }
    // BLOC P1 : Plus de stockage localStorage. Le tenantId est gere par le cookie session backend.
  };

  const requireTenantId = (): number => {
    if (tenantId === null) throw new Error('tenantId est requis.');
    return tenantId;
  };

  return (
    <TenantContext.Provider value={{ tenantId, setTenantId, isReady, requireTenantId }}>
      {children}
    </TenantContext.Provider>
  );
}

export const useTenant = () => {
  const context = useContext(TenantContext);
  if (!context) throw new Error('useTenant must be used within TenantProvider');
  return context;
};
