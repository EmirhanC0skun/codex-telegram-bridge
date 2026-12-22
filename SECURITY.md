# Güvenlik sınırları

## Erişim

Her Telegram mesajı ve callback için hem kullanıcı hem özel sohbet izin listesi doğrulanır. Grup, iletilmiş mesaj ve inline yürütme reddedilir. Proje ve sohbet filtreleri işletim sistemi sandbox'ından ayrı katmanlardır; Read Only profilinin okuma kapsamı proje diziniyle sınırlı değildir.

Örnek yapılandırma canlı bağlantıyı, yürütmeyi, yazmayı, tam erişimi ve dosya aktarımını kapalı tutar. Gerekli izinleri yalnız kendi yerel yapılandırmanızda açın. Codex profilinin dönen policy/reviewer/sandbox alanları kontrol edilir; uyumsuzluk sessiz yetki yükseltmeyle aşılmaz. Yerel servisler, dış eklentiler ve MCP işlemleri için tam ağ izolasyonu varsaymayın.

## Sırlar ve kayıtlar

Bot token'ı Windows DPAPI CurrentUser ile saklanır. Özel config, SQLite durum dosyaları, loglar ve yedekler kullanıcı/proje verisi içerir; yayımlanmaz. Alt süreç ortamı filtrelenir, görünür mesajlarda bilinen sır biçimleri maskelenir. Bu filtre tüm sırları, kodlanmış verileri veya görüntü içeriğini algılama garantisi vermez.

Telegram bot konuşmaları Secret Chat değildir. Dosya gönderimi içeriği karşı tarafa aktarır; yalnız paylaşılabilir dosyaları seçin. Dosya doğrulaması güvenli yürütme onayı anlamına gelmez. Yol, boyut, dosya türü ve izin kontrolleri aynı kullanıcı yetkisiyle çalışan kötü amaçlı koddan tam koruma sağlamaz.

## Yüksek yetki

Full Access Windows yönetici/UAC yetkisi vermez fakat aynı hesabın dosyalarına, kimlik bilgilerine ve DPAPI verisine erişebilir. Süre sınırı veya iptal önceki etkileri geri almaz; bağımsız alt süreçlerin tamamının sonlandığı garanti edilmez. Kalıcı kişisel tam erişim, süreli tek görev izninden farklıdır; [izin modlarını](TELEGRAM_CODEX_PERMISSION_MODES.md) inceleyin.

Komut/dosya onayları kullanıcı, sohbet, görev ve önizleme bağlamına bağlıdır. Beklenmeyen, süresi dolmuş veya değişmiş önizlemeler reddedilir. Her işlemin ayrıca onay isteyeceğini varsaymayın.

## Kesinti ve kurtarma

Tek bot kilidi ve görev kayıtları yinelenen yürütmeyi sınırlar. Sonucu belirsiz işler inceleme gerektirir; prompt otomatik yeniden oynatılmaz. Telegram gönderim zaman aşımı mesajın ulaşmadığı anlamına gelmez. Başka istemcilerin aktif sohbet kilitleri zorla aşılmaz. Durdurma köprünün kendi süreç nesline yöneliktir.

Şüpheli durumda yerel `Emergency-DisableBridge.ps1` aracını kullanın, görev etkilerini inceleyin ve token açığa çıktıysa BotFather'dan yenileyin. Özel dosyaları hata raporuna eklemeyin. Çevrimdışı test başarısı canlı Telegram, gerçek Codex veya tüm masaüstü senaryoları için doğrulama değildir.
