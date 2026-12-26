import type { Locale } from './locales';

/** Caption library on the Templates page. Keys match content/captionTemplates. */
const K = ['all', 'mine', 'marketing', 'audience', 'festive', 'holiday', 'business', 'add', 'copied', 'copy', 'hint'] as const;
const row = (...v: string[]): Record<string, string> => Object.fromEntries(K.map((k, i) => [k, v[i]]));

export const captionTemplateMessages: Record<Locale, Record<string, string>> = {
  en: row('All', 'Yours', 'Marketing', 'Audience', 'Festive', 'Holidays', 'Business news', 'New template', 'Copied', 'Copy', 'Pick one, fill in the [brackets], post.'),
  es: row('Todo', 'Tuyas', 'Marketing', 'Audiencia', 'Fiestas', 'Días especiales', 'Noticias del negocio', 'Nueva plantilla', 'Copiado', 'Copiar', 'Elige una, completa los [corchetes] y publica.'),
  fr: row('Tout', 'Les vôtres', 'Marketing', 'Audience', 'Fêtes', 'Jours spéciaux', 'Actualités', 'Nouveau modèle', 'Copié', 'Copier', 'Choisissez, remplissez les [crochets], publiez.'),
  de: row('Alle', 'Eigene', 'Marketing', 'Publikum', 'Feste', 'Feiertage', 'Firmennews', 'Neue Vorlage', 'Kopiert', 'Kopieren', 'Auswählen, [Klammern] ausfüllen, posten.'),
  ja: row('すべて', '自分用', '宣伝', 'フォロワー', 'お祭り', '祝日', 'お知らせ', '新しいテンプレート', 'コピーしました', 'コピー', '選んで[かっこ]を埋めて投稿。'),
  ko: row('전체', '내 템플릿', '마케팅', '팔로워', '명절', '기념일', '소식', '새 템플릿', '복사됨', '복사', '골라서 [괄호]만 채우고 올리세요.'),
  zh: row('全部', '我的', '营销', '互动', '节庆', '节日', '店铺通知', '新模板', '已复制', '复制', '选一个，填好[方括号]，发布。'),
  ms: row('Semua', 'Anda punya', 'Pemasaran', 'Pengikut', 'Perayaan', 'Hari istimewa', 'Berita bisnes', 'Templat baru', 'Disalin', 'Salin', 'Pilih satu, isi [kurungan], terus post.'),
  id: row('Semua', 'Milik Anda', 'Pemasaran', 'Pengikut', 'Perayaan', 'Hari spesial', 'Kabar bisnis', 'Templat baru', 'Disalin', 'Salin', 'Pilih satu, isi [kurung], lalu posting.'),
  th: row('ทั้งหมด', 'ของคุณ', 'การตลาด', 'ผู้ติดตาม', 'เทศกาล', 'วันพิเศษ', 'ข่าวร้าน', 'เทมเพลตใหม่', 'คัดลอกแล้ว', 'คัดลอก', 'เลือกหนึ่งแบบ เติมใน [วงเล็บ] แล้วโพสต์'),
  vi: row('Tất cả', 'Của bạn', 'Tiếp thị', 'Người theo dõi', 'Lễ hội', 'Ngày đặc biệt', 'Tin cửa hàng', 'Mẫu mới', 'Đã sao chép', 'Sao chép', 'Chọn một mẫu, điền [ngoặc vuông], rồi đăng.'),
};
