import type { Locale } from './locales';

/** A different text per network, in Create and on saved posts (components/ChannelTexts.tsx). */
const keys = ['open', 'close', 'all', 'others', 'follows', 'only', 'reset', 'own'] as const;

const table = (...v: string[]): Record<string, string> => Object.fromEntries(keys.map((k, i) => [k, v[i]]));

export const channelTextMessages: Record<Locale, Record<string, string>> = {
  en: table(
    'Different text per network', 'One text for all', 'All networks', 'Other networks',
    'Same text as the others until you change it.', 'Only {n} gets this text.', 'Use the shared text', 'Own text',
  ),
  ms: table(
    'Teks berbeza setiap rangkaian', 'Satu teks untuk semua', 'Semua rangkaian', 'Rangkaian lain',
    'Teks sama seperti yang lain sehingga anda mengubahnya.', 'Hanya {n} mendapat teks ini.', 'Guna teks bersama', 'Teks sendiri',
  ),
  es: table(
    'Texto distinto por red', 'Un texto para todas', 'Todas las redes', 'Otras redes',
    'Mismo texto que las demás hasta que lo cambies.', 'Solo {n} lleva este texto.', 'Usar el texto común', 'Texto propio',
  ),
  fr: table(
    'Texte différent par réseau', 'Un texte pour tous', 'Tous les réseaux', 'Autres réseaux',
    'Même texte que les autres tant que vous ne le changez pas.', 'Seul {n} reçoit ce texte.', 'Utiliser le texte commun', 'Texte propre',
  ),
  de: table(
    'Eigener Text pro Netzwerk', 'Ein Text für alle', 'Alle Netzwerke', 'Andere Netzwerke',
    'Gleicher Text wie bei den anderen, bis du ihn änderst.', 'Nur {n} bekommt diesen Text.', 'Gemeinsamen Text nutzen', 'Eigener Text',
  ),
  ja: table(
    'SNSごとに文章を変える', 'すべて同じ文章にする', 'すべてのSNS', 'その他のSNS',
    '変更するまでは、ほかと同じ文章です。', 'この文章は{n}だけに使われます。', '共通の文章に戻す', '個別の文章',
  ),
  ko: table(
    '채널마다 다른 글', '모두 같은 글', '모든 채널', '다른 채널',
    '바꾸기 전까지는 다른 채널과 같은 글입니다.', '이 글은 {n}에만 올라갑니다.', '공통 글 사용', '별도 글',
  ),
  zh: table(
    '为每个平台写不同文字', '全部使用同一文字', '所有平台', '其他平台',
    '修改之前，与其他平台文字相同。', '只有 {n} 使用这段文字。', '使用共用文字', '单独文字',
  ),
  id: table(
    'Teks berbeda per jaringan', 'Satu teks untuk semua', 'Semua jaringan', 'Jaringan lain',
    'Teksnya sama dengan yang lain sampai Anda mengubahnya.', 'Hanya {n} yang memakai teks ini.', 'Pakai teks bersama', 'Teks sendiri',
  ),
  th: table(
    'ใช้ข้อความต่างกันในแต่ละช่องทาง', 'ใช้ข้อความเดียวทั้งหมด', 'ทุกช่องทาง', 'ช่องทางอื่น',
    'ใช้ข้อความเดียวกับช่องทางอื่นจนกว่าคุณจะแก้ไข', 'ข้อความนี้ใช้กับ {n} เท่านั้น', 'ใช้ข้อความร่วม', 'ข้อความเฉพาะ',
  ),
  vi: table(
    'Nội dung riêng cho từng mạng', 'Một nội dung cho tất cả', 'Tất cả mạng', 'Các mạng khác',
    'Giống các mạng khác cho đến khi bạn sửa.', 'Chỉ {n} dùng nội dung này.', 'Dùng nội dung chung', 'Nội dung riêng',
  ),
};
