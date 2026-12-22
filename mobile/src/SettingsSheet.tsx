import { useState } from 'react';
import { RefreshCw, ShieldCheck, Trash2 } from 'lucide-react-native';
import { Button, Heading, Hint, Label, Notice, Section, Segmented } from './components';
import { openUrl } from './links';
import { DeleteDialog } from './DeleteDialog';
import { Sheet } from './Sheet';
import { appearances } from './theme';
import type { Meeting } from './useMeeting';
import type { Room } from './useRoom';

/** Appearance, privacy, deleting everything, support and the version. Messages of these actions stand here: the bar is covered. */
export function SettingsSheet({ visible, onClose, m, room, offline, disabled, appearance, setAppearance, onDelete }: { visible: boolean; onClose: () => void; m: Meeting; room: Room; offline: boolean; disabled: boolean;
  appearance: string; setAppearance: (look: string) => void; onDelete: () => void }) {
  const [asking, setAsking] = useState(false);
  const link = (label: string, url: string) => <Button label={label} tone="secondary" onPress={() => void openUrl(url, m.setError)} />;
  return <Sheet visible={visible} title="Gizlilik ve ayarlar" onClose={onClose} footer={m.busy || m.error || m.notice ? <Notice error={!m.busy && Boolean(m.error)}>{m.busy || m.error || m.notice}</Notice> : null}>
    <Heading small>Görünüm</Heading><Segmented label="Görünüm" items={[...appearances]} value={appearance} onChange={setAppearance} />
    <Section><Heading small>Gizlilik ve oturum</Heading>
      <Label>Üyelik gerekmez. Kişi adları, konumlar, sonuçlar ve oturum anahtarı cihazda yalnızca bellekte tutulur; dosyaya veya yedeğe yazılmaz. Cihazın güvenli deposunda bildirim onayınız (sürüm ve tarih), rehberi gördüğünüz bilgisi, görünüm seçiminiz ve kaydettiğiniz odaların adı ile erişim anahtarları saklanır.</Label>
      <Label>Sunucudaki buluşma verileri en geç iki saatte silinir. Kaydettiğiniz odanın adı ile üyelerin adları ve ulaşım tercihleri, oda 90 gün kullanılmazsa silinir; konumlar odayla birlikte kaydedilmez. Şehir paneli için kişilere bağlanamayan günlük toplamlar tutulur.</Label>
      <Label>Uygulamayı kapatmak sunucudaki verileri hemen silmez. Aşağıdaki düğme buluşmayı siler ve açık odanızı kapatır.</Label>
      <Button label="Buluşma verilerimi sil" icon={Trash2} tone="danger" onPress={() => setAsking(true)} disabled={disabled} />
      <Label>Konumunuz yalnızca ilgili düğmeye bastığınızda alınır. Arka planda konum takibi yapılmaz. Yer adı, link veya koordinat girişi için konum izni gerekmez.</Label>
      <Label>Konum çözümleme, mekân bilgileri ve yol süreleri Google Maps'ten gelir; saat seçtiğinizde bazı şehirlerde toplu taşıma süreleri belediyelerin açık sefer verisiyle hesaplanır. Llama, uygulama sunucusunda tercih metnini yorumlar; kişi konumu alanları modele gönderilmez. Reklam veya analitik SDK'sı yoktur.</Label>
      <Label>Hız ve maliyet kayıtları içerik taşımaz. Yapay zekâ bildirimlerinde yalnızca sorun türü ve kriter ağırlıkları 30 gün saklanır; tercih cümlesi veya kişi bilgisi eklenmez.</Label>
      <Button label="Gizlilik politikası" icon={ShieldCheck} tone="secondary" onPress={() => void openUrl('https://ortayol.web.tr/mobile-privacy.html', m.setError)} />
      {link('Kullanım koşulları', 'https://ortayol.web.tr/mobile-terms.html')}
      {link('Google gizlilik politikası', 'https://policies.google.com/privacy')}
    </Section>
    <Section><Heading small>Destek ve bağlantı</Heading>
      {link('Destek', 'https://ortayol.web.tr/destek.html')}
      <Button label="Bağlantıyı yenile" icon={RefreshCw} tone="secondary" onPress={() => void m.refresh()} disabled={disabled || offline} />
    </Section>
    <Section><Heading small>Model ve sonuçlar</Heading>
      <Label>Ortayol; puan, fiyat ve yakınlık ile adil yol süresi ve düşük karbon önceliklerinize göre sıralama yapar. Yakınlık kuş uçuşu mesafeye göre hesaplanır; yol süreleri ve CO₂ miktarı tahmindir. Sonuçlar gerçek ücret, erişilebilirlik veya yol güvenliği garantisi değildir.</Label>
      <Hint>Ortayol Mobil 0.1.0 - Built with Meta Llama 3</Hint></Section>
    {/* Inside this sheet: iOS shows a second dialog only from the one that is open. */}
    <DeleteDialog visible={asking} everything room={room} onClose={() => setAsking(false)} onDelete={() => { setAsking(false); onDelete(); }} />
  </Sheet>;
}
