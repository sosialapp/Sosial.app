import type { Locale } from './locales';

/** The YouTube rows in the composer (components/YoutubeOptions.tsx). Visibility uses the phone's words (src/i18n/index.ts). */
const keys = ['title', 'titlePh', 'titleHint', 'who', 'public', 'unlisted', 'private', 'publicNote', 'unlistedNote', 'privateNote'] as const;

const table = (...v: string[]): Record<string, string> => Object.fromEntries(keys.map((k, i) => [k, v[i]]));

export const youtubePostMessages: Record<Locale, Record<string, string>> = {
  en: table(
    'Video title', 'Title on YouTube', 'Leave it empty to use the first line of your text.', 'Who can see it', 'Public', 'Unlisted', 'Private',
    'Everyone can find and watch it.', 'Only people with the link can watch it.', 'Only you and people you choose on YouTube.',
  ),
  ms: table(
    'Tajuk video', 'Tajuk di YouTube', 'Biarkan kosong untuk guna baris pertama teks anda.', 'Siapa boleh lihat', 'Awam', 'Tidak tersenarai', 'Peribadi',
    'Semua orang boleh cari dan tonton.', 'Hanya orang yang ada pautan boleh tonton.', 'Hanya anda dan orang yang anda pilih di YouTube.',
  ),
  es: table(
    'Título del vídeo', 'Título en YouTube', 'Déjalo vacío para usar la primera línea de tu texto.', 'Quién puede verlo', 'Público', 'No listado', 'Privado',
    'Todos pueden encontrarlo y verlo.', 'Solo quien tenga el enlace puede verlo.', 'Solo tú y las personas que elijas en YouTube.',
  ),
  fr: table(
    'Titre de la vidéo', 'Titre sur YouTube', 'Laissez vide pour utiliser la première ligne de votre texte.', 'Qui peut la voir', 'Public', 'Non répertorié', 'Privé',
    'Tout le monde peut la trouver et la regarder.', 'Seules les personnes qui ont le lien peuvent la regarder.', 'Seulement vous et les personnes choisies sur YouTube.',
  ),
  de: table(
    'Videotitel', 'Titel auf YouTube', 'Leer lassen, um die erste Zeile deines Textes zu verwenden.', 'Wer es sehen kann', 'Öffentlich', 'Nicht gelistet', 'Privat',
    'Alle können es finden und ansehen.', 'Nur wer den Link hat, kann es ansehen.', 'Nur du und Personen, die du auf YouTube auswählst.',
  ),
  ja: table(
    '動画のタイトル', 'YouTubeでのタイトル', '空のままにすると、テキストの1行目が使われます。', '公開範囲', '公開', '限定公開', '非公開',
    '誰でも検索して視聴できます。', 'リンクを知っている人だけが視聴できます。', 'あなたとYouTubeで選んだ人だけが視聴できます。',
  ),
  ko: table(
    '동영상 제목', 'YouTube 제목', '비워 두면 텍스트의 첫 줄을 사용합니다.', '공개 범위', '공개', '일부 공개', '비공개',
    '누구나 찾아서 볼 수 있습니다.', '링크가 있는 사람만 볼 수 있습니다.', '나와 YouTube에서 선택한 사람만 볼 수 있습니다.',
  ),
  zh: table(
    '视频标题', 'YouTube 上的标题', '留空则使用正文的第一行。', '谁可以看', '公开', '不公开列出', '私享',
    '所有人都可以找到并观看。', '只有知道链接的人可以观看。', '只有你和你在 YouTube 上选择的人可以观看。',
  ),
  id: table(
    'Judul video', 'Judul di YouTube', 'Kosongkan untuk memakai baris pertama teks Anda.', 'Siapa yang bisa melihat', 'Publik', 'Tidak publik', 'Pribadi',
    'Semua orang bisa menemukan dan menontonnya.', 'Hanya orang yang punya tautan yang bisa menonton.', 'Hanya Anda dan orang yang Anda pilih di YouTube.',
  ),
  th: table(
    'ชื่อวิดีโอ', 'ชื่อบน YouTube', 'เว้นว่างไว้เพื่อใช้บรรทัดแรกของข้อความ', 'ใครดูได้บ้าง', 'สาธารณะ', 'ไม่เป็นสาธารณะ', 'ส่วนตัว',
    'ทุกคนค้นหาและดูได้', 'เฉพาะคนที่มีลิงก์เท่านั้นที่ดูได้', 'เฉพาะคุณและคนที่คุณเลือกบน YouTube',
  ),
  vi: table(
    'Tiêu đề video', 'Tiêu đề trên YouTube', 'Để trống để dùng dòng đầu tiên của nội dung.', 'Ai có thể xem', 'Công khai', 'Không công khai', 'Riêng tư',
    'Mọi người đều có thể tìm và xem.', 'Chỉ người có đường liên kết mới xem được.', 'Chỉ bạn và những người bạn chọn trên YouTube.',
  ),
};
