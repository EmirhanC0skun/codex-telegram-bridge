# Codex Telegram Bridge

Windows'ta çalışan Codex'i kendi Telegram botunuz üzerinden kullanmak için TypeScript köprüsü. Proje ve sohbet seçimi, görev gönderme, izin onayları, dosya aktarımı ve bağlantı kesintilerinden sonra durum kontrolü sunar.

## Gereksinimler

- Windows 10/11 ve Windows PowerShell 5.1.
- Node.js 24.x ve npm.
- Windows'ta kurulmuş, giriş yapılmış ve App Server arayüzüyle uyumlu bir Codex CLI.
- Kendi Telegram hesabınız ve BotFather üzerinden oluşturduğunuz bot.
- İsteğe bağlı görev çubuğu seçicisi için AutoHotkey v2.

## Kurulum

Proje klasöründe:

```powershell
npm ci
npm run check
.\scripts\Install-Bridge.ps1
```

Kurucu yeni `%LOCALAPPDATA%\CodexTelegramBridge` dizinine uygulamayı ve erişimi kısıtlı `private` dizinini oluşturur. Mevcut kurulumun üzerine yazmaz. Başlangıçta canlı bağlantı ve yürütme kapalıdır.

1. Telegram'da resmi **BotFather** hesabıyla kendi botunuzu oluşturun. Başka birinin botunu veya token'ını kullanmayın.
2. `private\config.local.json` dosyasında `codexExecutable` değerini kendi `codex.exe` yolunuzla, `projects` listesini kendi proje köklerinizle değiştirin. `allowedUserIds` ve `allowedChatIds` listelerine yalnız kendi doğruladığınız sayısal kimliklerinizi **metin olarak** ekleyin. Bu yerel dosyayı paylaşmayın.
3. Token'ı yalnız aşağıdaki yerel, gizli giriş isteyen komutla kaydedin. Token Windows DPAPI CurrentUser ile `private\telegram.dpapi` içinde saklanır; JSON'a veya komut satırına yazılmaz.

```powershell
$scripts = Join-Path $env:LOCALAPPDATA 'CodexTelegramBridge\app\scripts'
& (Join-Path $scripts 'Initialize-BridgeSecret.ps1') -EnableLiveSetup
& (Join-Path $scripts 'Start-Bridge.ps1') -CheckOnly
```

`CheckOnly` yalnız yapılandırmayı doğrular; Telegram/Codex bağlantısını test etmez. Hazır olduğunuzda yerel yapılandırmada `liveEnabled: true` seçin. Görev yürütmek için ayrıca `executionEnabled: true` ve uygun izin modu gerekir. İlk kullanımda `read-only` ile başlayın; yazma ve tam erişim kapılarını gereksiz yere açmayın.

```powershell
& (Join-Path $scripts 'Start-BridgeSupervisor.ps1')
```

İsteğe bağlı oturum açılışında başlatma için `Set-BridgeAutostart.ps1 -Action Plan` planı gösterir, `-Action Enable` görevi kaydeder. Görev normal kullanıcı haklarıyla çalışır. `tools/tray-selector/` altındaki seçici bu kurulumu yönetir; kullanım için yanındaki `KURULUM.txt` dosyasını okuyun.

## İzinler ve güvenlik

Observe yürütmez; Read Only geniş okumaya, Workspace Write çalışma alanına yazmaya, Full Access ise geniş dosya ve araç erişimine izin verir. Proje listesi bir işletim sistemi okuma sınırı değildir. Tam erişim aynı Windows hesabının sırlarına da erişebilir. Telegram konuşmaları Secret Chat değildir; hassas içerikleri göndermeyin.

Örnek yapılandırmada izinli kullanıcı/sohbet listeleri boştur ve `liveEnabled` kapalıdır. Bu repo çalışan bir botun kimlik bilgilerini içermez. Token, yerel yapılandırma, özel veritabanı ve yedekler Git'e eklenmemelidir.

- [Kullanım kılavuzu](TELEGRAM_BRIDGE_USER_GUIDE_LATEST.md)
- [İzin modları](TELEGRAM_CODEX_PERMISSION_MODES.md)
- [Güvenlik sınırları](SECURITY.md)
- [Test kapsamı](TEST_RESULTS.md)
- [Geliştirme alanları](TELEGRAM_CODEX_FULL_FEATURE_ROADMAP.md)
