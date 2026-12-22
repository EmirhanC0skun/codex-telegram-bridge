# Telegram Codex Bridge kullanım kılavuzu

Bu kılavuz Bridge **0.5.4** içindir. Günlük kullanım için normal mesaj yazabilir veya aşağıdaki komutları kullanabilirsiniz. [0.5.3 sürüm notları](RELEASE_NOTES_0.5.3.md) tarihsel referanstır.

## Komut yazmadan dosya istemek

- **“Yanıtı dosya olarak bana gönder.”** Son yanıt gerçek UTF-8 TXT eki olarak gelir. Read Only'de bilgisayara dosya yazma yetkisi verilmez.
- **“Şunu tabloya çevir, PNG olarak at.”** Projenin yazma izni açıksa Bridge'in ayırdığı yeni dosyaya üretim yapılır, dosya doğrulanır ve PNG gerçek belge eki olarak gönderilir. Read Only'de yeni PNG için izin seçmeniz istenir; sessizce Full Access açılmaz.
- **“Aynı dosyayı bana gönder.”** Seçili sohbetin son doğrulanmış dosyasını yeniden alırsınız. Yeni model görevi oluşmaz. Dosya değişmişse veya önceki teslim belirsizse otomatik yeniden gönderim yapılmaz.

`/sendfile` bilmek zorunda değilsiniz. Yalnız önizleme istediğinizde fotoğraf gönderilir; “PNG olarak gönder” orijinal dosyayı belge olarak korur. Dosya adı veya `C:\...` yazısı tek başına ek değildir. Telegram teslimi doğrulanamazsa bot “gönderildi” demez. “Sadece yerelde oluştur, gönderme” isteği Telegram eki oluşturmaz. Bu otomatik üretim akışı TXT ve PNG kapsamındadır; diğer formatlar destekleniyormuş gibi varsayılmamalıdır.

## Bilgisayarı açtıktan sonra

1. Windows hesabınıza giriş yapın. Otomatik başlatmayı etkinleştirdiyseniz Task Scheduler görevi kullanıcı oturumu açılışına bağlıdır. Normal kullanıcı haklarıyla ve interaktif oturumda çalışır.
2. Telegram'da kendi botunuzun özel sohbetine `/status` gönderin. Sürümü, Codex bağlantısını, izin modunu ve aktif görevi kontrol edin.
3. `/threads` veya `/search kelime` ile sohbet bulun. `/use 2` benzeri bir seçimden sonra `/where` ile proje ve sohbeti doğrulayın. `/ask Bana mevcut durumu kısa özetle.` ile devam edin.

VS Code ve WebUI açmadan Bridge kendi Codex App Server sürecini başlatır. Node.js 24, çalışan Windows Codex girişi, Telegram HTTPS bağlantısı ve botun DPAPI yapılandırması gerekir. Otomatik başlatma için önce yerel kurulumda zamanlanmış görevi etkinleştirin.

## Komutlar

| İhtiyaç | Komutlar |
|---|---|
| Menü ve durum | `/start`, `/help`, `/status`, `/health`, `/doctor` |
| Proje ve yeni sohbet | `/projects`, `/new demo`. İzinli bir alt klasör de seçilebilir. |
| Kayıtlı sohbetler | `/threads`, `/search kelime`, `/use 2`, `/where`, `/history 3`, `/release` |
| Görev ve sonuç | `/ask metin`, seçili sohbette serbest metin, `/cancel`, `/answer`, `/answer file`, `/diff` |
| Ayarlar | `/permissions`, `/model`, `/reasoning`, `/quota`, `/verbose off`, `/verbose status` |
| Dosyalar | `/files`, `/sendfile göreli/yol.txt` |
| Kişisel Full Access | `/terminal Get-Date`, `/cmd ver`, `/desktop istek`, `/screenshot pencere` |

Sohbet listesi izinli projelerin kapsamıyla sınırlıdır. Benzer başlıkları `/where` ve tam thread ID ile ayırt edin. `/release` köprünün kendi oturumunu bırakır. Başka istemcinin aktif writer kilidini aşmak yerine o istemcide turun bitmesini bekleyin.

### Sağlık ve tanılama

`/start`, sohbet, proje, izin, durum, sağlık ve yardım düğmelerini açar. `/health` kısa sistem özeti, `/doctor` ayrıntılı tanılama üretir. Sağlık ve tanılama model turu açmaz. `/doctor` SQLite quick_check, belirsiz görev sayısı, seçili sohbet, proje izin tavanı, disk ve o süreçteki son güvenli hata sınıfını gösterir. Fiziksel masaüstü uygunluğu veya ayrı kaynak dizini sürümü ölçülemiyorsa bilinmiyor gösterilir.

## İzinler, dosyalar ve masaüstü

- **Observe** sohbet bilgisi ve geçmiş içindir. **Read Only** model turuna ve geniş okumaya izin verir. Proje kaydı, Windows okuma sandbox sınırı değildir.
- **Workspace Write** uygun proje tavanında yazmayı açar. Native onay kartını ve gösterilen değişikliği okuyun. Belirsiz komutu tekrar göndermeden önce görev ve dosya durumunu kontrol edin.
- **Kişisel Full Access** yerel kapı açıksa doğrudan seçilir ve görevler arasında kalır. Normal Windows kullanıcısının geniş dosya, araç ve ağ erişimi geçerlidir. UAC yetkisi vermez. İşiniz bittiğinde `/permissions` ile **Salt Okunur** seçin. Örnek yapılandırmada restart sonrası Full tercihini koruma kapalıdır.
- Yüklenen dosyalar uygun proje ve izinle `.telegram-bridge\inbox` altında tutulur. Dosya açıklaması otomatik prompt olmaz. `/files` ile yolu görün. Varsayılan üst sınır dosya başına 4 MiB. Dar modların MIME, link, boyut ve dosya adı denetimleri vardır. Kişisel Full'da açık `/sendfile` isteği genel dosyaları orijinal baytlarıyla aktarabilir. Sır içeren dosyaları seçmeyin.
- Terminal sonuçları stdout, stderr ve exitCode içerir. Uzun yanıtın saklanan kısmı `/answer file` ile istenebilir. PowerShell UTF-8 kullanır. CMD'de Bridge her akışın ham baytlarını alır, geçerli UTF-8'i korur ve diğer çıktıyı yerel kod sayfasıyla çözer. Bir akışa farklı kodlamalar basan eski harici programların çıktısı yine karışabilir.
- `/desktop` için interaktif ve erişilebilir masaüstü gerekir. Görüntü istiyorsanız hedef pencereyi `/screenshot` ile açıkça belirtin. Görev sonunda kapanmayan bir pencerenin sahipliğini doğrulamadan kapatmayın. Harici yakalama kaynaklarının kapanışı ayrıca doğrulanır.

## Windows kontrolü ve sorun giderme

```powershell
$scripts = Join-Path $env:LOCALAPPDATA 'CodexTelegramBridge\app\scripts'
& (Join-Path $scripts 'Get-BridgeStatus.ps1')
& (Join-Path $scripts 'Set-BridgeAutostart.ps1') -Action Status
& (Join-Path $scripts 'Start-Bridge.ps1') -CheckOnly
```

İlk komut Bridge ve supervisor süreçlerini, ikinci zamanlanmış görevi, üçüncü yapılandırmayı kontrol eder. `CheckOnly` gerçek Telegram veya Codex bağlantı testi değildir. Çalışmıyorsa Windows oturumunuzda `Set-BridgeAutostart.ps1 -Action Start`, güvenli durdurma için `-Action Stop` kullanın.

Telegram geçici bağlantı sorunundan sonra köprü yeniden bağlanmayı dener. `interrupted` veya belirsiz bir sonuçta önce `/status` ve `/history` ile kontrol edin. Aynı isteği yeniden göndermek yeni iş oluşturur. Bilgisayar kapalı veya uykudayken bot yanıt veremez. Kilitli ama uyanık oturumda Telegram/terminal çalışabilir, masaüstü etkileşimi doğrulanamayabilir. Kullanıcı oturumu kapandığında interaktif köprü sona erebilir.

## Acil kilit, yedek ve geri dönüş

Windows PowerShell'de `& (Join-Path $scripts 'Emergency-DisableBridge.ps1')` yerel kalıcı durdurma işaretini yazar ve köprünün kendi süreçlerine kapanış ister. Telegram üzerinden açma yolu yoktur. Normal çalışmayı geri açmak için önce yerelde önceki görev ve etkilerini inceleyin. Kurulu süreçler duruyorsa, yalnız `%LOCALAPPDATA%\CodexTelegramBridge\private\emergency-disable` işaretini Windows üzerinden kaldırıp zamanlanmış görevi başlatın. Önceden gerçekleşmiş etkiler geri alınmaz.

`Backup-BridgeState.ps1 -Action Backup -SnapshotDirectory <yeni-korumalı-yol>` tutarlı SQLite kopyası, private config ve **şifreli** DPAPI kapsülü oluşturur. Bakım sırasında yapılandırma değişikliği yapılmayan boşta bir zaman seçin. `-Action Verify` manifest ve SQLite kontrolü yapar. `-Action RestoreCopy -SnapshotDirectory <yedek> -DataDirectory <yeni-izole-dizin>` mevcut dosyaların üstüne yazmadan prova kopyası kurar. Aynı Windows hesabı gerekir. Prova dizininden ikinci canlı bot başlatmayın. Yedekleri paylaşmayın.

Sürüm dağıtımı için önce aktif/belirsiz iş olmadığını doğrulayın ve çalışan app paketini yedekleyin. Uygulama geri dönüşünde yalnız app paketini geri alın. Canlı SQLite, offset ve DPAPI güncel kalır. Yeniden başlatma ve uyku sonrası davranışı kendi kurulumunuzda ayrıca doğrulayın.
