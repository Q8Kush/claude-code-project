# زول جوكي على Oracle Cloud
سكربت واحد بيركب كل شي لوحده: قاعدة البيانات، التطبيق، HTTPS، ونسخة احتياطية يومية. ما محتاج تكتب أوامر في السيرفر.

## 1. الحساب
سجل في cloud.oracle.com. غالباً بيطلب بطاقة للتحقق. **المنطقة (Home Region) ما بتتغير بعد التسجيل**، فاختار واحدة قريبة من السودان زي جدة. خليك على Always Free، وما تضغط Upgrade.

## 2. الشبكة (قبل السيرفر)
1. Networking ← Virtual Cloud Networks ← **Start VCN Wizard** ← Create VCN with Internet Connectivity ← الاسم `zol` ← Create.
2. افتح الشبكة ← Security Lists ← Default Security List ← **Add Ingress Rules**، وأضف قاعدتين:

| Source CIDR | Protocol | Destination Port |
|---|---|---|
| `0.0.0.0/0` | TCP | `80` |
| `0.0.0.0/0` | TCP | `443` |

## 3. السيرفر
Compute ← Instances ← **Create instance**:

| الخانة | الاختيار |
|---|---|
| Name | `zol-jockey` |
| Image | Canonical **Ubuntu 24.04** |
| Shape | Ampere ← `VM.Standard.A1.Flex` ← ‏**1 OCPU و2 GB**، وتأكد من علامة Always Free |
| Network | شبكة `zol` ← الـ **public** subnet ← Assign a public IPv4 address |
| SSH keys | نزّل المفتاح الخاص واحفظه. ما ترسله لأي زول |
| Advanced options ← Management ← **Paste cloud-init script** | النص تحت |

```bash
#!/bin/bash
for i in $(seq 30); do curl -fsSL https://raw.githubusercontent.com/Q8Kush/claude-code-project/main/deploy/oracle/setup.sh -o /root/setup.sh && break; sleep 10; done
bash /root/setup.sh
```

لو طلع **Out of capacity**: جرب Availability Domain تاني أو وقت تاني، أو اختار `VM.Standard.E2.1.Micro` (مجاني، أضعف، والسكربت بيشتغل عليه).

## 4. الرابط
انتظر حوالي 10 دقايق، وخد الـ Public IP من صفحة السيرفر، وبدّل النقاط بشرطات. مثال: `203.0.113.7` بيبقى:

`https://203-0-113-7.sslip.io/passenger/` · `/driver/` · `/admin/`

## 5. حساب المدير بتاعك
ادخل `/admin/` بـ `owner@jockey.demo` و`Jockey@2026` ← الموظفين والصلاحيات ← موظف جديد ← إيميلك ← الدور «المدير العام» ← كلمة مرور مؤقتة. ادخل بيه، وغيّر كلمة المرور، وفعّل التحقق بخطوتين.
**النسخة دي تجريبية وحساباتها منشورة. ما تدخل فيها بيانات ناس حقيقية.**

## لو ما اشتغل
| المشكلة | الحل |
|---|---|
| الصفحة ما بتفتح نهائي | راجع قاعدتي 80 و443 في الخطوة 2، والـ public subnet |
| خطأ شهادة أو HTTPS | انتظر ربع ساعة. لو استمر، الاسم المجاني ممكن يكون وصل حد الشهادات: استعمل دومين بتاعك أو اسم مجاني من DuckDNS موجه للـ IP، وشغل `sudo DOMAIN=اسمك bash /root/setup.sh` |
| داير تعرف حصل شنو | من Cloud Shell: `ssh -i المفتاح ubuntu@الـIP` ثم `sudo tail -50 /var/log/zol-jockey.log` |

**تحديث التطبيق:** `sudo bash /root/setup.sh` · **النسخ الاحتياطية:** `/var/backups/zol-jockey` (يومية، آخر 7). هي على نفس السيرفر، فنزّل نسخة عندك من وقت للتاني.

## حدود المجاني
- Oracle ممكن توقف السيرفر المجاني لو استعماله أقل من 20% في المعالج والشبكة والذاكرة مع بعض لمدة 7 أيام. عشان كدا اخترنا 2 GB بس، لأن التطبيق بياخد منها نسبة أكبر.
- ممكن توقف الحساب لو ما دخلته 30 يوم.
- للتشغيل الحقيقي غيّر في `/opt/zol-jockey/deploy/oracle/.env` إلى `APP_ENV=production` و`DEMO_MODE=false` **مع قاعدة بيانات جديدة**، وأضف مزود رمز الدخول. راجع `status-report.md`.
