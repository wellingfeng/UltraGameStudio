import { t, type Locale, type TranslationKey } from '@/lib/i18n';

export function voiceDictationErrorText(locale: Locale, errorCode: string): string {
  const map: Record<string, TranslationKey> = {
    'permission-denied': 'dock.voiceInputErrorPermission',
    'no-device': 'dock.voiceInputErrorNoDevice',
    'device-busy': 'dock.voiceInputErrorBusy',
    unsupported: 'dock.voiceInputErrorUnsupported',
    auth: 'dock.voiceInputErrorAuth',
    'endpoint-not-found': 'dock.voiceInputErrorNotFound',
    'rate-limit': 'dock.voiceInputErrorRateLimit',
  };
  return t(locale, map[errorCode] ?? 'dock.voiceInputErrorGeneric');
}

export function voiceDictationShowDetail(errorCode: string): boolean {
  return errorCode !== 'permission-denied' && errorCode !== 'no-device' && errorCode !== 'device-busy' && errorCode !== 'unsupported';
}
