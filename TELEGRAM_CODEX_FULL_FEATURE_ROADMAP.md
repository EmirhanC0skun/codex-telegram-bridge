# Geliştirme alanları

Mimari Node.js 24, TypeScript, Windows DPAPI, SQLite durum kaydı, Telegram HTTPS polling ve köprüye ait Codex App Server sürecinden oluşur.

Mevcut kaynak kod; proje/sohbet seçimi, görevler, izin menüsü, model/akıl yürütme seçimi, dosya aktarımı, yanıtı dosya olarak teslim etme, durum kurtarma, supervisor ve isteğe bağlı Windows otomatik başlatmayı içerir.

## Ayrı doğrulama gerektiren alanlar

- Farklı Codex sürümleri ve Windows ortamlarında protokol/sandbox uyumluluğu.
- Diğer istemcilerle sohbet sahipliği devri ve aktif kilit görünürlüğü.
- Gerçek internet kesintisi, uyku/uyanma ve yeniden başlatma senaryoları.
- Masaüstü otomasyonunda pencere ve harici yakalama kaynağı yaşam döngüsü.
- Tam erişimde alt süreç yönetimi ve iptal sonrası kalıcı etkilerin incelenmesi.

Yeni çalışmalar izole test ortamlarında doğrulanmalıdır. Fixture testleri gerçek Telegram teslimi veya native araç izolasyonu yerine geçmez. Kişisel canlı test kayıtları bu depoda yayımlanmaz; yayın kontrolünün kapsamı [TEST_RESULTS.md](TEST_RESULTS.md) içindedir.
