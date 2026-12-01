import type { UserRole, UserStatus } from '@garita/shared';
import type { Request } from 'express';

export interface AuthenticatedUser {
  userId: string;
  companyId: string;
  role: UserRole;
  status: UserStatus;
  clientId?: string | null;
  suspension?: { shiftIds: string[]; panicIds: string[] };
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
  correlationId?: string;
}

export interface FirebaseIdentityProvider {
  verifyIdToken(token: string): Promise<{ uid: string }>;
  createDisabledUser(email: string): Promise<{ uid: string }>;
  deleteUser(uid: string): Promise<void>;
  setEmail(uid: string, email: string): Promise<void>;
  setDisabled(uid: string, disabled: boolean): Promise<void>;
  revokeRefreshTokens(uid: string): Promise<void>;
  generatePasswordResetLink(email: string): Promise<string>;
}

export const FIREBASE_IDENTITY_PROVIDER = Symbol('FIREBASE_IDENTITY_PROVIDER');
