import { useAuth } from "./useAuth";
import { useTenant } from "@/contexts/TenantContext";

/**
 * Hook centralisé pour accéder à l'état global de l'application
 * Combine les données d'authentification et de tenant
 */
export function useAppState() {
  const auth = useAuth();
  const tenant = useTenant();

  return {
    user: auth.user,
    isAuthenticated: auth.isAuthenticated,
    loading: auth.loading,
    error: auth.error,
    tenantId: tenant.tenantId,
    logout: auth.logout,
    refresh: auth.refresh,
    setTenantId: tenant.setTenantId,
    requireTenantId: tenant.requireTenantId,
    isReady: auth.loading === false && tenant.isReady,
    hasRole: (role: string) => {
      const userRole = auth.user?.role;
      return Boolean(userRole && (userRole === role || userRole === "admin"));
    },
    isAdmin: auth.user?.role === "admin",
    isManager: auth.user?.role === "manager" || auth.user?.role === "admin",
    isAgent: Boolean(auth.user),
  };
}
