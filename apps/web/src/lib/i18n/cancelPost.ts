import type { Locale } from './locales';

/** Cancel a scheduled post (components/CancelPostDialog.tsx). Same words as the phone's src/i18n/cancelPost.ts. */
const keys = ['cancel', 'title', 'draft', 'draftB', 'del', 'delB', 'rest', 'restB', 'keep', 'delTitle', 'busy', 'failed'] as const;

const table = (...v: string[]): Record<string, string> => Object.fromEntries(keys.map((k, i) => [k, v[i]]));

export const cancelPostMessages: Record<Locale, Record<string, string>> = {
  en: table(
    'Cancel post', 'Cancel this post?', 'Move to drafts', 'It won’t go out. You can schedule it again later.',
    'Delete post', 'It won’t go out, and it is removed from Sosial for good.',
    'Stop the other channels', 'What is already posted stays live. The rest won’t go out.',
    'Keep it', 'Delete this post?', 'This post is going out right now. Try again in a minute.', 'Could not cancel this post. Try again.',
  ),
  ms: table(
    'Batalkan siaran', 'Batalkan siaran ini?', 'Alih ke draf', 'Ia tidak akan disiarkan. Anda boleh jadualkan semula kemudian.',
    'Padam siaran', 'Ia tidak akan disiarkan dan dibuang terus daripada Sosial.',
    'Hentikan saluran lain', 'Yang sudah disiarkan kekal. Yang lain tidak akan disiarkan.',
    'Kekalkan', 'Padam siaran ini?', 'Siaran ini sedang dihantar sekarang. Cuba lagi sebentar.', 'Siaran ini tidak dapat dibatalkan. Cuba lagi.',
  ),
  es: table(
    'Cancelar publicación', '¿Cancelar esta publicación?', 'Mover a borradores', 'No se publicará. Puedes volver a programarla más tarde.',
    'Eliminar publicación', 'No se publicará y se elimina de Sosial para siempre.',
    'Detener los demás canales', 'Lo ya publicado sigue visible. El resto no se publicará.',
    'Conservarla', '¿Eliminar esta publicación?', 'Esta publicación está saliendo ahora mismo. Inténtalo en un minuto.', 'No se pudo cancelar esta publicación. Inténtalo de nuevo.',
  ),
  fr: table(
    'Annuler la publication', 'Annuler cette publication ?', 'Déplacer vers les brouillons', 'Elle ne sera pas publiée. Vous pourrez la reprogrammer plus tard.',
    'Supprimer la publication', 'Elle ne sera pas publiée et sera supprimée définitivement de Sosial.',
    'Arrêter les autres canaux', 'Ce qui est déjà publié reste en ligne. Le reste ne sera pas publié.',
    'La garder', 'Supprimer cette publication ?', 'Cette publication est en cours d’envoi. Réessayez dans une minute.', 'Impossible d’annuler cette publication. Réessayez.',
  ),
  de: table(
    'Post abbrechen', 'Diesen Post abbrechen?', 'Zu Entwürfen verschieben', 'Er geht nicht raus. Du kannst ihn später neu planen.',
    'Post löschen', 'Er geht nicht raus und wird endgültig aus Sosial entfernt.',
    'Andere Kanäle stoppen', 'Was schon gepostet ist, bleibt online. Der Rest geht nicht raus.',
    'Behalten', 'Diesen Post löschen?', 'Dieser Post geht gerade raus. Versuch es in einer Minute noch einmal.', 'Der Post konnte nicht abgebrochen werden. Versuch es noch einmal.',
  ),
  ja: table(
    '投稿を取り消す', 'この投稿を取り消しますか？', '下書きに移動', '投稿されません。あとでもう一度予約できます。',
    '投稿を削除', '投稿されず、Sosialから完全に削除されます。',
    '残りのチャンネルを止める', '投稿済みのものはそのまま残ります。残りは投稿されません。',
    '残す', 'この投稿を削除しますか？', 'この投稿はちょうど送信中です。1分ほどしてからもう一度お試しください。', 'この投稿を取り消せませんでした。もう一度お試しください。',
  ),
  ko: table(
    '게시물 취소', '이 게시물을 취소할까요?', '초안으로 이동', '게시되지 않습니다. 나중에 다시 예약할 수 있습니다.',
    '게시물 삭제', '게시되지 않으며 Sosial에서 완전히 삭제됩니다.',
    '나머지 채널 중지', '이미 올라간 게시물은 그대로 유지됩니다. 나머지는 게시되지 않습니다.',
    '유지', '이 게시물을 삭제할까요?', '지금 게시되는 중입니다. 잠시 후 다시 시도하세요.', '이 게시물을 취소하지 못했습니다. 다시 시도하세요.',
  ),
  zh: table(
    '取消发布', '取消这条帖子？', '移到草稿', '它不会发布。您可以稍后重新安排。',
    '删除帖子', '它不会发布，并会从 Sosial 永久删除。',
    '停止其他渠道', '已发布的内容会保留，其余的不会发布。',
    '保留', '删除这条帖子？', '这条帖子正在发布。请一分钟后再试。', '无法取消这条帖子。请重试。',
  ),
  id: table(
    'Batalkan postingan', 'Batalkan postingan ini?', 'Pindahkan ke draf', 'Postingan tidak akan terbit. Anda bisa menjadwalkannya lagi nanti.',
    'Hapus postingan', 'Postingan tidak akan terbit dan dihapus permanen dari Sosial.',
    'Hentikan channel lainnya', 'Yang sudah terbit tetap tayang. Sisanya tidak akan terbit.',
    'Biarkan', 'Hapus postingan ini?', 'Postingan ini sedang diterbitkan. Coba lagi sebentar lagi.', 'Postingan ini tidak bisa dibatalkan. Coba lagi.',
  ),
  th: table(
    'ยกเลิกโพสต์', 'ยกเลิกโพสต์นี้ไหม', 'ย้ายไปฉบับร่าง', 'โพสต์นี้จะไม่เผยแพร่ คุณตั้งเวลาใหม่ภายหลังได้',
    'ลบโพสต์', 'โพสต์นี้จะไม่เผยแพร่ และจะถูกลบออกจาก Sosial ถาวร',
    'หยุดช่องทางที่เหลือ', 'ส่วนที่โพสต์แล้วจะยังอยู่ ส่วนที่เหลือจะไม่เผยแพร่',
    'เก็บไว้', 'ลบโพสต์นี้ไหม', 'โพสต์นี้กำลังเผยแพร่อยู่ ลองใหม่ในอีกสักครู่', 'ยกเลิกโพสต์นี้ไม่ได้ ลองอีกครั้ง',
  ),
  vi: table(
    'Hủy bài đăng', 'Hủy bài đăng này?', 'Chuyển vào bản nháp', 'Bài sẽ không được đăng. Bạn có thể lên lịch lại sau.',
    'Xóa bài đăng', 'Bài sẽ không được đăng và bị xóa vĩnh viễn khỏi Sosial.',
    'Dừng các kênh còn lại', 'Nội dung đã đăng vẫn giữ nguyên. Phần còn lại sẽ không được đăng.',
    'Giữ lại', 'Xóa bài đăng này?', 'Bài này đang được đăng. Hãy thử lại sau một phút.', 'Không thể hủy bài đăng này. Hãy thử lại.',
  ),
};
