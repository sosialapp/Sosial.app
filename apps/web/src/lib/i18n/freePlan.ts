import type { Locale } from './locales';
import { freePlan as id } from './more/id';
import { freePlan as th } from './more/th';
import { freePlan as vi } from './more/vi';

/** The Free plan's limits as the app shows them (lib/freePlan.ts, p324). */
const en: Record<string, string> = {
  fuTitle: '{used} of {limit} free posts used this month',
  fuNote: 'A post counts once, however many channels it goes to. Resets on {date}.',
  fuNear: '{n} left until {date}. Upgrade for unlimited posts.',
  fuFull: 'You have used your free posts for this month. Your drafts are safe, and you can schedule from {date} onwards.',
  fuTrial: 'Try a paid plan free for 7 days',
  fuPlans: 'See plans',
  flTitle: 'See what is working',
  flBody: 'Top posts, channel results, comment reports, best times, longer date ranges and exports are on paid plans.',
  flRange: 'Longer date ranges are on paid plans',
  flThread: 'AI threads are on paid plans.',
  flOne: 'One version for all your channels. Paid plans write a different one for each.',
};

const es: Record<string, string> = {
  fuTitle: '{used} de {limit} publicaciones gratis usadas este mes',
  fuNote: 'Una publicación cuenta una sola vez, vaya a los canales que vaya. Se reinicia el {date}.',
  fuNear: 'Te quedan {n} hasta el {date}. Mejora tu plan para publicar sin límite.',
  fuFull: 'Ya usaste tus publicaciones gratis de este mes. Tus borradores están a salvo y puedes programar a partir del {date}.',
  fuTrial: 'Prueba un plan de pago gratis 7 días',
  fuPlans: 'Ver planes',
  flTitle: 'Descubre qué funciona',
  flBody: 'Las mejores publicaciones, los resultados por canal, los informes de comentarios, las mejores horas, los periodos largos y las exportaciones están en los planes de pago.',
  flRange: 'Los periodos más largos están en los planes de pago',
  flThread: 'Los hilos con IA están en los planes de pago.',
  flOne: 'Una versión para todos tus canales. Los planes de pago escriben una distinta para cada uno.',
};

const fr: Record<string, string> = {
  fuTitle: '{used} publications gratuites sur {limit} utilisées ce mois-ci',
  fuNote: 'Une publication compte une seule fois, quel que soit le nombre de canaux. Remise à zéro le {date}.',
  fuNear: 'Il en reste {n} jusqu’au {date}. Passez à un plan payant pour publier sans limite.',
  fuFull: 'Vous avez utilisé vos publications gratuites du mois. Vos brouillons sont conservés et vous pouvez programmer à partir du {date}.',
  fuTrial: 'Essayer un plan payant gratuitement pendant 7 jours',
  fuPlans: 'Voir les plans',
  flTitle: 'Voyez ce qui marche',
  flBody: 'Les meilleures publications, les résultats par canal, les rapports de commentaires, les meilleurs horaires, les périodes plus longues et les exports sont dans les plans payants.',
  flRange: 'Les périodes plus longues sont dans les plans payants',
  flThread: 'Les fils écrits par l’IA sont dans les plans payants.',
  flOne: 'Une seule version pour tous vos canaux. Les plans payants en écrivent une différente pour chacun.',
};

const de: Record<string, string> = {
  fuTitle: '{used} von {limit} kostenlosen Posts in diesem Monat genutzt',
  fuNote: 'Ein Post zählt nur einmal, egal auf wie vielen Kanälen. Neustart am {date}.',
  fuNear: 'Noch {n} bis zum {date}. Mit einem Upgrade postest du ohne Limit.',
  fuFull: 'Deine kostenlosen Posts für diesen Monat sind aufgebraucht. Deine Entwürfe bleiben erhalten, und du kannst ab dem {date} planen.',
  fuTrial: 'Bezahlplan 7 Tage kostenlos testen',
  fuPlans: 'Pläne ansehen',
  flTitle: 'Sieh, was funktioniert',
  flBody: 'Top-Posts, Ergebnisse pro Kanal, Kommentarberichte, beste Zeiten, längere Zeiträume und Exporte gibt es in den Bezahlplänen.',
  flRange: 'Längere Zeiträume gibt es in den Bezahlplänen',
  flThread: 'KI-Threads gibt es in den Bezahlplänen.',
  flOne: 'Eine Version für alle deine Kanäle. Bezahlpläne schreiben für jeden Kanal eine eigene.',
};

const ja: Record<string, string> = {
  fuTitle: '今月の無料投稿 {limit} 件中 {used} 件を使用',
  fuNote: 'いくつのチャンネルに投稿しても 1 件と数えます。{date}にリセットされます。',
  fuNear: '{date}まで残り {n} 件です。アップグレードすると無制限に投稿できます。',
  fuFull: '今月の無料投稿を使い切りました。下書きはそのまま残り、{date}以降の予約はできます。',
  fuTrial: '有料プランを 7 日間無料で試す',
  fuPlans: 'プランを見る',
  flTitle: '何が効果的かを確認',
  flBody: '人気の投稿、チャンネル別の結果、コメントレポート、最適な時間、長い期間、エクスポートは有料プランで使えます。',
  flRange: '長い期間は有料プランで使えます',
  flThread: 'AI スレッドは有料プランで使えます。',
  flOne: 'すべてのチャンネル共通の 1 つの文章です。有料プランではチャンネルごとに書き分けます。',
};

const ko: Record<string, string> = {
  fuTitle: '이번 달 무료 게시물 {limit}개 중 {used}개 사용',
  fuNote: '여러 채널에 올려도 게시물 하나로 계산됩니다. {date}에 초기화됩니다.',
  fuNear: '{date}까지 {n}개 남았습니다. 업그레이드하면 제한 없이 게시할 수 있습니다.',
  fuFull: '이번 달 무료 게시물을 모두 사용했습니다. 초안은 그대로 보관되며 {date} 이후로 예약할 수 있습니다.',
  fuTrial: '유료 플랜 7일 무료 체험',
  fuPlans: '플랜 보기',
  flTitle: '무엇이 효과적인지 확인하세요',
  flBody: '인기 게시물, 채널별 성과, 댓글 보고서, 최적 시간, 더 긴 기간, 내보내기는 유료 플랜에서 사용할 수 있습니다.',
  flRange: '더 긴 기간은 유료 플랜에서 볼 수 있습니다',
  flThread: 'AI 스레드는 유료 플랜에서 사용할 수 있습니다.',
  flOne: '모든 채널에 쓰는 하나의 문구입니다. 유료 플랜은 채널마다 다르게 작성합니다.',
};

const zh: Record<string, string> = {
  fuTitle: '本月免费帖子已用 {used}/{limit} 条',
  fuNote: '一条帖子无论发到多少个渠道都只算一次。{date}重置。',
  fuNear: '{date}前还剩 {n} 条。升级后可不限量发布。',
  fuFull: '本月的免费帖子已用完。草稿会保留，你可以安排{date}及之后的发布。',
  fuTrial: '免费试用付费方案 7 天',
  fuPlans: '查看方案',
  flTitle: '看看哪些内容有效',
  flBody: '热门帖子、各渠道表现、评论报告、最佳时间、更长的时间范围和导出功能需付费方案。',
  flRange: '更长的时间范围需付费方案',
  flThread: 'AI 线程需付费方案。',
  flOne: '所有渠道共用一个版本。付费方案会为每个渠道分别撰写。',
};

const ms: Record<string, string> = {
  fuTitle: '{used} daripada {limit} siaran percuma digunakan bulan ini',
  fuNote: 'Satu siaran dikira sekali sahaja, walau ke berapa banyak saluran. Ditetapkan semula pada {date}.',
  fuNear: 'Tinggal {n} hingga {date}. Naik taraf untuk siaran tanpa had.',
  fuFull: 'Siaran percuma anda untuk bulan ini sudah habis. Draf anda selamat, dan anda boleh menjadualkan mulai {date}.',
  fuTrial: 'Cuba pelan berbayar percuma selama 7 hari',
  fuPlans: 'Lihat pelan',
  flTitle: 'Lihat apa yang berkesan',
  flBody: 'Siaran teratas, prestasi saluran, laporan komen, masa terbaik, julat tarikh lebih panjang dan eksport tersedia dalam pelan berbayar.',
  flRange: 'Julat tarikh lebih panjang tersedia dalam pelan berbayar',
  flThread: 'Bebenang AI tersedia dalam pelan berbayar.',
  flOne: 'Satu versi untuk semua saluran anda. Pelan berbayar menulis versi berbeza untuk setiap saluran.',
};

export const freePlanMessages: Record<Locale, Record<string, string>> = { en, es, fr, de, ja, ko, zh, ms, id, th, vi };
