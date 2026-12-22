import { Linking, Share } from 'react-native';
import { destinationOnlyUrl, shareText } from './domain';
import type { Recommendation } from './types';

// Each ends in a message for the page that asked, or in nothing when it worked.
type Failed = (message: string) => void;

export async function openUrl(url: string, failed: Failed) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error();
    await Linking.openURL(url);
  } catch { failed('Bağlantı açılamadı. Daha sonra yeniden deneyin.'); }
}
export async function openDirections(place: Recommendation, failed: Failed) {
  let url;
  try { url = destinationOnlyUrl(place.directions_url); } catch { return failed('Yol tarifi bağlantısı doğrulanamadı.'); }
  await openUrl(url, failed);
}
export async function sharePlace(place: Recommendation, failed: Failed) {
  try { await Share.share({ message: shareText(place) }); } catch { failed('Paylaşım açılamadı.'); }
}
