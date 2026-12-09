import { createContext, useContext, useState, ReactNode } from "react";
import { useGetMe, getGetMeQueryKey } from "@workspace/api-client-react";
import type { User } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useLocation } from "wouter";

export type ExtendedUser = User & {
  businessId?: number | null;
  businessName?: string | null;
  expiresAt?: string | null;
  subscriptionExpired?: boolean;
};

type AuthContextType = {
  user: ExtendedUser | null;
  isLoading: boolean;
  login: (token: string) => void;
  logout: () => void;
  refreshUser: () => Promise<void>;
  isAuthenticated: boolean;
};

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [hasToken, setHasToken] = useState<boolean>(() => !!localStorage.getItem("auth_token"));
  const [, setLocation] = useLocation();
  const queryClient = useQueryClient();

  const { data: user, isLoading: isUserLoading, refetch } = useGetMe({
    query: {
      queryKey: getGetMeQueryKey(),
      enabled: hasToken,
      retry: false,
      staleTime: 60 * 1000,
      refetchOnWindowFocus: true,
      refetchOnMount: false,
    },
  });

  const login = (newToken: string) => {
    queryClient.clear();
    localStorage.setItem("auth_token", newToken);
    setHasToken(true);
    setTimeout(() => refetch(), 0);
  };

  const logout = () => {
    localStorage.removeItem("auth_token");
    setHasToken(false);
    queryClient.clear();
    setLocation("/login");
  };

  const refreshUser = async () => {
    await refetch();
  };

  const isLoading = isUserLoading && hasToken;

  return (
    <AuthContext.Provider
      value={{
        user: (user as ExtendedUser) || null,
        isLoading,
        login,
        logout,
        refreshUser,
        isAuthenticated: !!user,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

const AUTH_FALLBACK: AuthContextType = {
  user: null,
  isLoading: true,
  isAuthenticated: false,
  login: () => {},
  logout: () => {},
  refreshUser: async () => {},
};

export function useAuth() {
  return useContext(AuthContext) ?? AUTH_FALLBACK;
}
