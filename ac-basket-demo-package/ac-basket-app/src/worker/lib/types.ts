import type { UserPublic } from '../../shared/types';

export type AppEnv = Omit<Env, 'KV' | 'PHOTOS_BUCKET' | 'SESSION_SECRET' | 'GDRIVE_BRIDGE_URL' | 'GDRIVE_BRIDGE_TOKEN'> & {
  readonly KV?: KVNamespace;
  readonly PHOTOS_BUCKET?: R2Bucket;
  readonly SESSION_SECRET?: string;
  readonly GDRIVE_CLIENT_ID?: string;
  readonly GDRIVE_CLIENT_SECRET?: string;
  readonly GDRIVE_REFRESH_TOKEN?: string;
  readonly GDRIVE_BRIDGE_URL?: string;
  readonly GDRIVE_BRIDGE_TOKEN?: string;
};

export interface AppVariables {
  user: UserPublic;
  sessionTokenHash: string;
}

export type HonoEnv = {
  Bindings: AppEnv;
  Variables: AppVariables;
};
