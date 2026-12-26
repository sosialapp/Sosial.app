/**
 * Ready-made captions every workspace starts with (Templates page and the
 * composer's template rail). [square brackets] are the parts to fill in.
 * Written in English and Malay; other languages see the English ones.
 */
export const CAPTION_CATEGORIES = ['marketing', 'audience', 'festive', 'holiday', 'business'] as const;
export type CaptionCategory = (typeof CAPTION_CATEGORIES)[number];

interface Words {
  name: string;
  body: string;
}
interface CaptionTemplate {
  id: string;
  cat: CaptionCategory;
  en: Words;
  ms: Words;
}

export const CAPTION_TEMPLATES: CaptionTemplate[] = [
  /* ------------------------------------------------------------ marketing */
  {
    id: 'new-product', cat: 'marketing',
    en: { name: 'New product', body: 'It’s here. Meet [product].\n\nMade for [who it is for] who are tired of [problem].\n\nPrice: [price]\nWhere: [link in bio / shop address]\n\nWho wants the first one?' },
    ms: { name: 'Produk baru', body: 'Dah sampai! Kenalkan [produk].\n\nKhas untuk [siapa] yang dah penat dengan [masalah].\n\nHarga: [harga]\nBeli di: [link di bio / alamat kedai]\n\nSiapa nak yang pertama?' },
  },
  {
    id: 'limited-offer', cat: 'marketing',
    en: { name: 'Offer that ends soon', body: '[X]% off [product] until [day], [time].\n\nNo code needed. The price goes back up after that.\n\nTap the link in bio before it ends.' },
    ms: { name: 'Tawaran hampir tamat', body: 'Diskaun [X]% untuk [produk] sampai [hari], [masa].\n\nTak perlu kod. Lepas tu harga naik semula.\n\nTekan link di bio sebelum tamat.' },
  },
  {
    id: 'comment-keyword', cat: 'marketing',
    en: { name: 'Comment a word, get a DM', body: 'Want the [price list / free guide / link]?\n\nComment “[WORD]” and we’ll send it to your DM.' },
    ms: { name: 'Komen satu perkataan, dapat DM', body: 'Nak [senarai harga / panduan percuma / link]?\n\nKomen “[PERKATAAN]” dan kami hantar terus ke DM anda.' },
  },
  {
    id: 'customer-words', cat: 'marketing',
    en: { name: 'What a customer said', body: '“[Their exact words]”\n\nThank you, [name].\n\n[Name] came to us with [problem]. [Time] later: [result].\n\nWant the same? Send us a message.' },
    ms: { name: 'Kata pelanggan', body: '“[Ayat sebenar pelanggan]”\n\nTerima kasih, [nama].\n\n[Nama] datang dengan [masalah]. [Tempoh] kemudian: [hasil].\n\nNak hasil yang sama? Mesej kami.' },
  },
  {
    id: 'before-after', cat: 'marketing',
    en: { name: 'Before and after', body: 'Before: [how it looked]\nAfter: [how it looks now]\n\nIt took [time]. Here is what we did:\n1. [step]\n2. [step]\n3. [step]\n\nSave this for later.' },
    ms: { name: 'Sebelum dan selepas', body: 'Sebelum: [keadaan dulu]\nSelepas: [keadaan sekarang]\n\nAmbil masa [tempoh]. Ini yang kami buat:\n1. [langkah]\n2. [langkah]\n3. [langkah]\n\nSimpan post ini.' },
  },
  {
    id: 'back-in-stock', cat: 'marketing',
    en: { name: 'Back in stock', body: 'You asked. [Product] is back.\n\nLast time it sold out in [time]. We have [number] this round.\n\nLink in bio.' },
    ms: { name: 'Stok dah ada', body: 'Ramai yang tanya. [Produk] dah ada semula.\n\nKali lepas habis dalam [tempoh]. Kali ini ada [jumlah] sahaja.\n\nLink di bio.' },
  },
  {
    id: 'price-answer', cat: 'marketing',
    en: { name: 'How much is it?', body: '“How much is [service]?”\n\nIt starts at [price]. That includes:\n• [item]\n• [item]\n• [item]\n\nNo extra charges. Message us to book.' },
    ms: { name: 'Berapa harganya?', body: '“Berapa harga [servis]?”\n\nBermula dari [harga]. Termasuk:\n• [perkara]\n• [perkara]\n• [perkara]\n\nTiada caj lain. Mesej kami untuk tempah.' },
  },
  {
    id: 'last-call', cat: 'marketing',
    en: { name: 'Last call', body: 'Last day for [offer].\n\n[Number] left. We close orders at [time] tonight.\n\nLink in bio.' },
    ms: { name: 'Panggilan terakhir', body: 'Hari terakhir untuk [tawaran].\n\nTinggal [jumlah]. Tempahan tutup jam [masa] malam ini.\n\nLink di bio.' },
  },
  /* ------------------------------------------------------------- audience */
  {
    id: 'this-or-that', cat: 'audience',
    en: { name: 'This or that', body: '[Option A] or [option B]?\n\nYou can only keep one. Tell us in the comments.' },
    ms: { name: 'Yang ini atau yang itu', body: '[Pilihan A] atau [pilihan B]?\n\nBoleh pilih satu saja. Jawab di komen.' },
  },
  {
    id: 'ask-anything', cat: 'audience',
    en: { name: 'Ask us anything', body: 'We’ve done [your work] for [number] years.\n\nAsk us anything about [topic]. We’re answering every comment until [time].' },
    ms: { name: 'Tanya apa saja', body: 'Kami dah buat [kerja anda] selama [jumlah] tahun.\n\nTanya apa saja tentang [topik]. Kami jawab semua komen sampai [masa].' },
  },
  {
    id: 'help-us-choose', cat: 'audience',
    en: { name: 'Help us choose', body: 'We can’t decide, so you will.\n\n1. [option]\n2. [option]\n3. [option]\n\nComment a number. The winner goes on sale [date].' },
    ms: { name: 'Tolong kami pilih', body: 'Kami tak boleh buat keputusan, jadi anda yang pilih.\n\n1. [pilihan]\n2. [pilihan]\n3. [pilihan]\n\nKomen nombor. Yang menang mula dijual [tarikh].' },
  },
  {
    id: 'quick-tip', cat: 'audience',
    en: { name: 'One quick tip', body: 'Most people get [topic] wrong.\n\nThey [common mistake].\nDo this instead: [better way].\n\nSend this to someone who needs it.' },
    ms: { name: 'Satu tip ringkas', body: 'Ramai yang salah tentang [topik].\n\nMereka [kesilapan biasa].\nBuat begini: [cara lebih baik].\n\nHantar kepada kawan yang perlukan ini.' },
  },
  {
    id: 'giveaway', cat: 'audience',
    en: { name: 'Giveaway', body: 'We’re giving away [prize].\n\nTo enter:\n1. Follow @[you]\n2. Like this post\n3. Tag a friend in the comments\n\nEnds [date]. We announce the winner here on [date].' },
    ms: { name: 'Giveaway', body: 'Kami nak bagi [hadiah] percuma.\n\nCara masuk:\n1. Follow @[anda]\n2. Like post ini\n3. Tag seorang kawan di komen\n\nTamat [tarikh]. Pemenang diumumkan di sini pada [tarikh].' },
  },
  {
    id: 'meet-us', cat: 'audience',
    en: { name: 'New here? Meet us', body: 'New here? Hi, we’re [business].\n\nWe [what you do] in [place], since [year].\n\nThree things to know:\n• [fact]\n• [fact]\n• [fact]\n\nSay hi and tell us where you’re from.' },
    ms: { name: 'Baru di sini? Kenali kami', body: 'Baru di sini? Hai, kami [bisnes].\n\nKami [apa yang anda buat] di [tempat], sejak [tahun].\n\nTiga perkara tentang kami:\n• [fakta]\n• [fakta]\n• [fakta]\n\nTegur kami dan beritahu anda dari mana.' },
  },
  {
    id: 'behind-the-scenes', cat: 'audience',
    en: { name: 'Behind the scenes', body: 'What you see: [the finished thing].\n\nWhat you don’t: [the work behind it].\n\nThis is a normal [day] for us. What should we show next?' },
    ms: { name: 'Di sebalik tabir', body: 'Yang anda nampak: [hasil siap].\n\nYang anda tak nampak: [kerja di sebaliknya].\n\nBeginilah hari [hari] kami. Nak tengok apa lepas ini?' },
  },
  {
    id: 'milestone', cat: 'audience',
    en: { name: 'Thank you for the milestone', body: '[Number] of you.\n\nWe started with [how it began]. Thank you for every order, comment and share.\n\nTo celebrate: [offer or gift], today only.' },
    ms: { name: 'Terima kasih, dah cecah', body: '[Jumlah] orang.\n\nKami bermula dengan [permulaan]. Terima kasih untuk setiap tempahan, komen dan share.\n\nUntuk raikan: [tawaran atau hadiah], hari ini sahaja.' },
  },
  /* -------------------------------------------------------------- festive */
  {
    id: 'ramadan', cat: 'festive',
    en: { name: 'Ramadan', body: 'Ramadan Mubarak from all of us at [business].\n\nOur hours this month:\n[days]: [time] to [time]\n\nMay it be a peaceful month for you and your family.' },
    ms: { name: 'Ramadan', body: 'Selamat berpuasa daripada kami semua di [bisnes].\n\nWaktu operasi bulan ini:\n[hari]: [masa] hingga [masa]\n\nSemoga Ramadan ini membawa ketenangan buat anda sekeluarga.' },
  },
  {
    id: 'eid', cat: 'festive',
    en: { name: 'Hari Raya / Eid', body: 'Selamat Hari Raya and Eid Mubarak.\n\nThank you for being with us this year. We wish you a safe trip home and a full table.\n\nWe’re closed [date] to [date], and back on [date].' },
    ms: { name: 'Hari Raya', body: 'Selamat Hari Raya Aidilfitri, maaf zahir dan batin.\n\nTerima kasih kerana bersama kami tahun ini. Hati-hati di jalan raya dan selamat beraya bersama keluarga.\n\nKami tutup [tarikh] hingga [tarikh], dan buka semula [tarikh].' },
  },
  {
    id: 'lunar-new-year', cat: 'festive',
    en: { name: 'Chinese New Year', body: 'Gong Xi Fa Cai!\n\nMay the new year bring you good health, good business and good food.\n\nOur gift to you: [offer] until [date].' },
    ms: { name: 'Tahun Baru Cina', body: 'Gong Xi Fa Cai!\n\nSemoga tahun baru ini membawa kesihatan, rezeki dan kegembiraan.\n\nHadiah daripada kami: [tawaran] sampai [tarikh].' },
  },
  {
    id: 'deepavali', cat: 'festive',
    en: { name: 'Deepavali / Diwali', body: 'Happy Deepavali to everyone celebrating.\n\nMay your home be full of light, family and too many sweets.\n\nWith love from [business].' },
    ms: { name: 'Deepavali', body: 'Selamat Hari Deepavali kepada semua yang meraikan.\n\nSemoga rumah anda dipenuhi cahaya, keluarga dan juadah yang sedap.\n\nIkhlas daripada [bisnes].' },
  },
  {
    id: 'mid-autumn', cat: 'festive',
    en: { name: 'Mid-Autumn Festival', body: 'Happy Mid-Autumn Festival.\n\nTonight: turn off the laptop, cut the mooncake, look up.\n\nWhich filling is your favourite? Ours is [flavour].' },
    ms: { name: 'Pesta Tanglung', body: 'Selamat menyambut Pesta Tanglung.\n\nMalam ini: tutup laptop, potong kuih bulan, pandang ke langit.\n\nPerisa kegemaran anda? Kami pilih [perisa].' },
  },
  {
    id: 'christmas', cat: 'festive',
    en: { name: 'Christmas', body: 'Merry Christmas from the [business] team.\n\nStill need a gift? Order by [date] and it arrives before the 25th.\n\nLink in bio.' },
    ms: { name: 'Krismas', body: 'Selamat Hari Krismas daripada pasukan [bisnes].\n\nMasih cari hadiah? Tempah sebelum [tarikh], sampai sebelum 25 hari bulan.\n\nLink di bio.' },
  },
  /* -------------------------------------------------------------- holiday */
  {
    id: 'new-year', cat: 'holiday',
    en: { name: 'New Year', body: 'Goodbye [old year]. Hello [new year].\n\nLast year you helped us [achievement]. This year we’re working on [goal].\n\nWhat’s one thing you want to do this year?' },
    ms: { name: 'Tahun Baru', body: 'Selamat tinggal [tahun lama]. Selamat datang [tahun baru].\n\nTahun lepas anda bantu kami [pencapaian]. Tahun ini kami sasarkan [matlamat].\n\nApa satu perkara yang anda nak buat tahun ini?' },
  },
  {
    id: 'valentines', cat: 'holiday',
    en: { name: 'Valentine’s Day', body: 'For the one who [small kind thing they do].\n\n[Product] for Valentine’s Day, [price]. Order by [date].\n\nTag the person who should be buying this.' },
    ms: { name: 'Hari Kekasih', body: 'Untuk dia yang [perkara kecil yang dia buat].\n\n[Produk] untuk Hari Kekasih, [harga]. Tempah sebelum [tarikh].\n\nTag orang yang patut beli ini.' },
  },
  {
    id: 'mothers-day', cat: 'holiday',
    en: { name: 'Mother’s Day', body: 'She remembers everyone’s birthday. This day is hers.\n\n[Product or offer] for Mother’s Day, until [date].\n\nTell us one thing your mum always says.' },
    ms: { name: 'Hari Ibu', body: 'Dia ingat hari jadi semua orang. Hari ini, giliran dia.\n\n[Produk atau tawaran] sempena Hari Ibu, sampai [tarikh].\n\nApa ayat yang ibu anda selalu cakap?' },
  },
  {
    id: 'fathers-day', cat: 'holiday',
    en: { name: 'Father’s Day', body: 'He says he doesn’t want anything. He does.\n\n[Product or offer] for Father’s Day, until [date].\n\nWhat’s the best thing your dad taught you?' },
    ms: { name: 'Hari Bapa', body: 'Dia kata tak nak apa-apa. Sebenarnya nak.\n\n[Produk atau tawaran] sempena Hari Bapa, sampai [tarikh].\n\nApa perkara terbaik yang ayah ajar anda?' },
  },
  {
    id: 'black-friday', cat: 'holiday',
    en: { name: 'Black Friday / 11.11', body: 'Our biggest sale of the year starts [date], [time].\n\n• [product]: [old price] now [new price]\n• [product]: [old price] now [new price]\n\nTurn on notifications so you don’t miss it.' },
    ms: { name: 'Black Friday / 11.11', body: 'Jualan terbesar tahun ini bermula [tarikh], [masa].\n\n• [produk]: [harga lama] kini [harga baru]\n• [produk]: [harga lama] kini [harga baru]\n\nHidupkan notifikasi supaya tak terlepas.' },
  },
  {
    id: 'halloween', cat: 'holiday',
    en: { name: 'Halloween', body: 'The scariest thing about [your work]? [Funny true thing].\n\nHappy Halloween. Tell us yours in the comments.' },
    ms: { name: 'Halloween', body: 'Perkara paling seram tentang [kerja anda]? [Perkara lucu yang betul].\n\nSelamat Halloween. Kongsi cerita anda di komen.' },
  },
  {
    id: 'national-day', cat: 'holiday',
    en: { name: 'National Day', body: 'Happy National Day, [country].\n\nProudly [made / run / served] here since [year].\n\nWhat do you love most about home?' },
    ms: { name: 'Hari Kebangsaan', body: 'Selamat Hari Kebangsaan, [negara].\n\nDengan bangganya [dibuat / beroperasi] di sini sejak [tahun].\n\nApa yang paling anda sayang tentang negara kita?' },
  },
  /* ------------------------------------------------------------- business */
  {
    id: 'closed-holiday', cat: 'business',
    en: { name: 'Closed for a holiday', body: 'We’re closed on [date] for [holiday].\n\nOrders placed that day go out on [date]. Messages get a reply when we’re back.\n\nThank you for your patience.' },
    ms: { name: 'Tutup sempena cuti', body: 'Kami tutup pada [tarikh] sempena [cuti].\n\nTempahan pada hari itu dihantar pada [tarikh]. Mesej dibalas apabila kami buka semula.\n\nTerima kasih atas kesabaran anda.' },
  },
  {
    id: 'new-hours', cat: 'business',
    en: { name: 'New opening hours', body: 'New hours from [date]:\n\nMon to Fri: [time] to [time]\nSat: [time] to [time]\nSun: [open / closed]\n\nSave this post.' },
    ms: { name: 'Waktu operasi baru', body: 'Waktu baru mulai [tarikh]:\n\nIsnin hingga Jumaat: [masa] hingga [masa]\nSabtu: [masa] hingga [masa]\nAhad: [buka / tutup]\n\nSimpan post ini.' },
  },
  {
    id: 'hiring', cat: 'business',
    en: { name: 'We’re hiring', body: 'We’re looking for a [job title] in [place].\n\nYou’ll [main task].\nYou need [must-have].\nPay: [range]\n\nSend your CV to [email] by [date]. Know someone good? Tag them.' },
    ms: { name: 'Jawatan kosong', body: 'Kami mencari [jawatan] di [tempat].\n\nTugas: [tugas utama]\nKelayakan: [syarat]\nGaji: [julat]\n\nHantar CV ke [emel] sebelum [tarikh]. Ada kawan yang sesuai? Tag dia.' },
  },
  {
    id: 'new-place', cat: 'business',
    en: { name: 'New location', body: 'We’re opening in [place] on [date].\n\n[Address]\n[Opening hours]\n\nThe first [number] customers get [gift]. See you there?' },
    ms: { name: 'Cawangan baru', body: 'Kami buka di [tempat] pada [tarikh].\n\n[Alamat]\n[Waktu operasi]\n\n[Jumlah] pelanggan pertama dapat [hadiah]. Jumpa di sana?' },
  },
  {
    id: 'event', cat: 'business',
    en: { name: 'Event invite', body: 'Join us for [event].\n\nDate: [date]\nTime: [time]\nPlace: [place / live on this page]\nCost: [free / price]\n\nSave your seat with the link in bio.' },
    ms: { name: 'Jemputan acara', body: 'Jom sertai [acara].\n\nTarikh: [tarikh]\nMasa: [masa]\nTempat: [tempat / live di page ini]\nYuran: [percuma / harga]\n\nTempah tempat di link bio.' },
  },
  {
    id: 'slots-open', cat: 'business',
    en: { name: 'Booking slots open', body: '[Month] bookings are open.\n\nStill free:\n• [day], [time]\n• [day], [time]\n• [day], [time]\n\nMessage us your slot. First to message gets it.' },
    ms: { name: 'Slot tempahan dibuka', body: 'Tempahan untuk [bulan] dah dibuka.\n\nMasih kosong:\n• [hari], [masa]\n• [hari], [masa]\n• [hari], [masa]\n\nMesej slot pilihan anda. Siapa cepat dia dapat.' },
  },
];

export interface ReadyCaption {
  id: string;
  cat: CaptionCategory;
  name: string;
  title: string;
  body: string;
}

export function readyCaptions(locale: string): ReadyCaption[] {
  return CAPTION_TEMPLATES.map((t) => {
    const w = locale === 'ms' ? t.ms : t.en;
    return { id: `ready:${t.id}`, cat: t.cat, name: w.name, title: '', body: w.body };
  });
}
