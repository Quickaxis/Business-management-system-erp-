import "server-only";
export {
  isFcmConfigured,
  parseFirebaseServiceAccountFromEnv,
  sendFcmNotificationToUser,
  shouldSendFcmOnce,
} from "./fcm-core";
