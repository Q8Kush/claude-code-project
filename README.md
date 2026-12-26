# زول جوكي — Zol Jockey

منصة مشاوير ركشات لعطبرة والخرطوم: تطبيق العميل، تطبيق السائق، لوحة الإدارة، ومكتب ذكي ثلاثي الأبعاد، على سيرفر واحد.

## تجربة سريعة بدون تركيب
[افتحه في GitHub Codespaces](https://codespaces.new/Q8Kush/claude-code-project?quickstart=1) ← Create codespace، وانتظر كم دقيقة، وبعدها من تبويب **Ports** افتح رابط 8080. الرابط مؤقت وبيقيف مع الـ codespace.

## التشغيل على جهازك
**بالأسهل (Docker):** `docker compose up --build` ثم افتح http://localhost:8080

**بدون Docker:** Node 22+ وPostgreSQL 16:
```bash
createdb jockey                       # والمستخدم jockey / jockey أو غيّر DATABASE_URL
npm ci
DEMO_MODE=true OTP_PROVIDER=console npm start
```

## الحسابات التجريبية
| | الدخول |
|---|---|
| عميل عطبرة | `0900000001` · رمز `123456` |
| عميل الخرطوم | `0900000002` · رمز `123456` |
| سائق عطبرة | `0900000011` · رمز `123456` |
| سائق الخرطوم | `0900000015` · رمز `123456` |
| سائق في انتظار الاعتماد | `0900000021` · رمز `123456` |
| المدير العام | `owner@jockey.demo` · `Jockey@2026` |
| العمليات، المالية، الدعم، الاعتماد، التسويق | `ops@` `finance@` `support@` `approvals@` `marketing@` ‏jockey.demo · نفس كلمة المرور |

كوبون: `JOCKEY10`. في سائقين وعملاء آليين يردوا عليك لو جربت تطبيق واحد لوحدك (`DEMO_BOTS=false` يوقفهم). الأسعار والقرارات في النسخة دي **تجريبية وما معتمدة**، والحسابات دي ما بتشتغل في وضع الإنتاج.

## المستندات
| الملف | لمنو |
|---|---|
| [docs/admin-manual.md](docs/admin-manual.md) | الإدارة والموظفين |
| [docs/passenger-guide.md](docs/passenger-guide.md) · [docs/driver-guide.md](docs/driver-guide.md) | العميل · السائق |
| [docs/status-report.md](docs/status-report.md) | **المكتمل والناقص بصراحة** |
| [docs/decisions-legal-costs.md](docs/decisions-legal-costs.md) | القرارات المعلقة، المراجعة القانونية، التكلفة |
| [docs/architecture.md](docs/architecture.md) | المطورين |
| [docs/oracle-cloud.md](docs/oracle-cloud.md) | **التشغيل على سيرفر Oracle المجاني خطوة بخطوة** |
| [docs/deployment.md](docs/deployment.md) · [docs/backup-recovery.md](docs/backup-recovery.md) | النشر · النسخ الاحتياطي |
| [docs/testing.md](docs/testing.md) | الاختبارات الآلية واليدوية |

## أوامر
`npm test` · `npm run test:e2e` · `npm run load` · `npm run backup` · `npm run restore` · `npm run check-books` · `npm run create-admin`

بيانات الطرق والأماكن © مساهمو OpenStreetMap وOverture Maps (رخصة ODbL).
