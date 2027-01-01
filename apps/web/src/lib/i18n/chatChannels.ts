import type { Locale } from './locales';

/**
 * The "Chats and customers" group on the Channels page: WhatsApp Business,
 * which answers people and never publishes a post.
 */
const keys = ['title', 'intro', 'ultimate', 'plans', 'open', 'more', 'ask'] as const;
type Key = (typeof keys)[number];
type Texts = Record<Key, string>;

const en: Texts = {
  title: 'Chats and customers',
  intro: 'Answer your customers in Sosial',
  ultimate: 'Included in Ultimate',
  plans: 'See plans',
  open: 'Open in CRM',
  more: 'Connect another number',
  ask: 'Ask an owner or admin to connect it',
};

export const chatChannelMessages: Record<Locale, Texts> = {
  en,
  es: { title: 'Chats y clientes', intro: 'Responde a tus clientes en Sosial', ultimate: 'Incluido en Ultimate', plans: 'Ver planes', open: 'Abrir en CRM', more: 'Conectar otro número', ask: 'Pide a un propietario o administrador que lo conecte' },
  fr: { title: 'Discussions et clients', intro: 'Répondez à vos clients dans Sosial', ultimate: 'Inclus dans Ultimate', plans: 'Voir les offres', open: 'Ouvrir dans le CRM', more: 'Connecter un autre numéro', ask: 'Demandez à un propriétaire ou administrateur de le connecter' },
  de: { title: 'Chats und Kunden', intro: 'Antworte deinen Kunden in Sosial', ultimate: 'In Ultimate enthalten', plans: 'Tarife ansehen', open: 'Im CRM öffnen', more: 'Weitere Nummer verbinden', ask: 'Bitte einen Inhaber oder Admin, es zu verbinden' },
  ja: { title: 'チャットと顧客', intro: 'Sosialでお客様に返信できます', ultimate: 'Ultimateに含まれます', plans: 'プランを見る', open: 'CRMで開く', more: '別の番号を接続', ask: 'オーナーか管理者に接続を依頼してください' },
  ko: { title: '채팅과 고객', intro: 'Sosial에서 고객에게 답장하세요', ultimate: 'Ultimate에 포함', plans: '요금제 보기', open: 'CRM에서 열기', more: '다른 번호 연결', ask: '소유자나 관리자에게 연결을 요청하세요' },
  zh: { title: '聊天与客户', intro: '在 Sosial 中回复客户', ultimate: '包含在 Ultimate 中', plans: '查看套餐', open: '在 CRM 中打开', more: '连接另一个号码', ask: '请让所有者或管理员来连接' },
  ms: { title: 'Sembang dan pelanggan', intro: 'Balas pelanggan anda dalam Sosial', ultimate: 'Termasuk dalam Ultimate', plans: 'Lihat pelan', open: 'Buka dalam CRM', more: 'Sambung nombor lain', ask: 'Minta pemilik atau admin untuk menyambungkannya' },
  id: { title: 'Chat dan pelanggan', intro: 'Balas pelanggan Anda di Sosial', ultimate: 'Termasuk dalam Ultimate', plans: 'Lihat paket', open: 'Buka di CRM', more: 'Hubungkan nomor lain', ask: 'Minta pemilik atau admin untuk menghubungkannya' },
  th: { title: 'แชทและลูกค้า', intro: 'ตอบลูกค้าของคุณใน Sosial', ultimate: 'รวมอยู่ใน Ultimate', plans: 'ดูแพ็กเกจ', open: 'เปิดใน CRM', more: 'เชื่อมต่อหมายเลขอื่น', ask: 'ขอให้เจ้าของหรือแอดมินเชื่อมต่อให้' },
  vi: { title: 'Trò chuyện và khách hàng', intro: 'Trả lời khách hàng ngay trong Sosial', ultimate: 'Có trong gói Ultimate', plans: 'Xem các gói', open: 'Mở trong CRM', more: 'Kết nối số khác', ask: 'Hãy nhờ chủ sở hữu hoặc quản trị viên kết nối' },
};
