# Ortayol Sistem Mimarisi

## 1. Yüksek Seviye Veri Akışı

```text
[Web (React/Vite) & Mobil (Expo/RN)]
   │  Konumlar (RAM, 2 saat TTL) + Ulaşım Modları + Zaman Aralığı
   │  Mekân Türleri (44 seçenek) + Puan/Fiyat/Yakınlık + Adalet/CO₂/Erişilebilirlik
   ▼
[FastAPI Backend + Güvenlik/Oturum/CSRF + Maliyet Koruması]
   ├── Kural tabanlı okuma ───────► Yazılan gün, saat ve öncelikler (wishes.py, modelsiz)
   ├── Yerel Ollama (llama3:8b) ──► Onaylı Türkçe Tercih & Plan Taslağı (konumsuz)
   ├── Google Places (New) ───────► Aday Mekânlar + basamaksız giriş + haftalık çalışma saatleri
   ├── rRAPTOR GTFS Motoru ───────► İzmir, Konya, Gaziantep, Kocaeli kapıdan kapıya
   │   (transit_gtfs.py, saf Py)    saat dilimi × mekân süreleri (0 Google Routes çağrısı)
   ├── Ön eleme ──────────────────► Arama bölgesi ve kısa liste (ücretsiz tahminlerle)
   ├── Google Routes / OSRM ──────► GTFS dışı şehirler ve araç/yaya/bisiklet rotaları
   ├── Çok Ölçütlü Skorlama ──────► En adil (saat, mekân) + en geç çıkış + Jain Adalet + CO₂ + Yoğunluk
   └── Anonim Şehir Paneli ───────► ~1 km ızgara, günlük toplam, 3 günde k ≥ 10
                                    (Leaflet + OpenStreetMap /#sehir)
```

## 2. rRAPTOR GTFS Toplu Taşıma Motoru (`backend/app/services/transit_gtfs.py`)

- Harici kütüphane gerektirmez; yalnızca Python standart kütüphanesiyle yazılmıştır.
- Zaman çizelgelerini `array('i')` sütunlarıyla (~8 bayt / `stop_time`) konum-öncelikli sıkışık bellekte tutar; ~2 milyon satırlık büyükşehir tarifeleri 66–104 MB RAM içinde 0,4–1,3 saniyede yüklenir.
- Çoklu kalkış saatleri için **rRAPTOR** (Range-RAPTOR) kullanır: sonraki kalkış dilimlerinin etiketleri önceki dilimler için yeniden kullanılarak kişi başına `4 saat × 3 mekân` sorgusu ortanca 0,1–0,3 saniyede, en çok yaklaşık 0,5 saniyede tamamlanır.
- Takvimi 180 günden eski kalmış beslemeler (ör. eski banliyö verisi) sessizce sahte süre üretmek yerine otomatik dışarıda bırakılır ve kullanıcıya açık notla bildirilir.

## 3. Saat ve Mekân Seçimi

1. **Arama bölgesi (`search_centre.py`):** Tarifeyle yolculuk eden gruplarda, kişilerin arasındaki iyi hizmet alan bölgeler gerçek yol süresiyle karşılaştırılır. Kazanç %10'dan azsa haritadaki orta nokta kullanılır. Google çağrısı yapmaz.
2. **Kısa liste (`shortlist.py`):** Bulunan mekânların tümü ücretsiz tahminlerle (tarife varsa seferler, yoksa mesafe ve ortalama hız) karşılaştırılır; yalnızca umut verenler için kesin rota istenir.
3. **Çalışma saatleri (`opening_hours.py`):** Google'ın düzenli haftalık saatleri kullanılır. Buluşma saatinde kapalı olan veya 60 dakikadan az süre açık kalacak mekân önerilmez. Resmî tatil değişiklikleri istenmez; arayüz bunu söyler.
4. **Saat dilimleri:** Sefer verisi olan şehirde ve grupta toplu taşıma kullanan varsa her mekân aralıktaki her saatte puanlanır, bugün artık yetişilemeyecek saatler atlanır. Gece yarısından sonraki buluşmalarda bir önceki günün seferleri, resmî tatilde pazar tarifesi esas alınır.
5. **En geç çıkış:** Saat önerildiğinde herkese, buluşmaya yetiştiren son çıkış saati yazılır.

Sonuçlardan sonra saat aralığı ve öncelikler yeni bir Google mekân araması olmadan değiştirilebilir. Yöntem, kurgusal gruplarla `backend/scripts/evaluate_meeting_time.py` üzerinden ölçülür (`TRANSIT_DATA_DIR` ile sefer dosyaları gerekir).

## 4. Sefer Dosyalarının Yenilenmesi

Sunucu dosyaları haftada bir yeniler. ESHOT ve Kocaeli siteleri yurt dışındaki sunuculardan gelen bağlantıları zaman aşımına uğratabilir; bu durumda eski kopya kullanılmaya devam eder. Böyle bir sunucuda dosyalar Türkiye'deki bir bilgisayardan indirilip (`transit_service.refresh_feeds`) `<TRANSIT_DATA_DIR>/<şehir>/` altına (`izmir`, `konya`, `gaziantep`, `kocaeli`) aynı adlarla kopyalanmalıdır. Değişken boşsa klasör veritabanının yanındaki `gtfs/` olur; Docker kurulumunda bu `/opt/ortayol/deploy/data/gtfs/<şehir>/` klasörüdür ve sahipliği `10001:10001` yapılmalıdır. ESHOT takvimi yaklaşık iki ay ileriyi kapsar.

## 5. Gizlilik ve KVKK Tasarımı

- Gerçek kişi başlangıç konumları, ham harita bağlantıları ve senaryo rota matrisleri yalnızca RAM oturumlarında tutulur ve en geç 2 saat sonunda silinir; SQLite veritabanına yazılmaz.
- Kayıtlı odalar yalnızca oda adı, üye görünen adı, ulaşım biçimi ve SHA-256 hashli erişim anahtarlarını saklar (konum içermez; 90 gün hareketsizlikte silinir).
- Şehir Paneli (`city_panel.py`), gerçek aramalardan yalnızca önerilen ilk mekânın ~1 km ızgara hücresini, grup büyüklüğünü, en uzun yolculuk süresini ve toplu taşıma sayısını günlük toplam olarak biriktirir; en az 3 ayrı günde (`MIN_DAYS = 3`) toplam 10 buluşma (`MIN_MEETINGS = 10`) içermeyen hiçbir hücre API'den yayımlanmaz.
- Doğal dil tercih yorumlayıcısına konum veya kişisel bilgi gönderilmez; kişi adları model çağrısından önce anonimleştirilir.
