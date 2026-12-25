import type { Locale } from './locales';
import { videoEditor as id } from './more/id';
import { videoEditor as th } from './more/th';
import { videoEditor as vi } from './more/vi';

/** The video editor in Create (components/VideoEditor.tsx). */
const keys = [
  'edit', 'title', 'add', 'clips', 'clip', 'trim', 'start', 'end', 'split', 'splitNo', 'mute', 'unmute', 'earlier', 'later',
  'remove', 'text', 'addText', 'textPh', 'textNew', 'size', 'color', 'look', 'outline', 'box', 'shows', 'dragHint', 'shape',
  'original', 'fill', 'play', 'pause', 'position', 'cancel', 'save', 'making', 'stay', 'discard', 'tooLong', 'tooMany',
  'opening', 'errOpen', 'errBrowser', 'errSound', 'errMake', 'errLoad',
] as const;

const table = (...v: string[]): Record<string, string> => Object.fromEntries(keys.map((k, i) => [k, v[i]]));

const en = table(
  'Edit video', 'Edit video', 'Add clip', 'Clips', 'Clip {n}', 'Trim', 'Start', 'End', 'Split here', 'Move the playhead further into the clip to split it.',
  'Mute', 'Unmute', 'Move earlier', 'Move later', 'Remove', 'Text', 'Add text', 'Write your text', 'Your text', 'Size', 'Color', 'Style', 'Outline', 'Box',
  'Shows from', 'Drag the text on the video to move it.', 'Shape', 'Original', 'Fill the frame', 'Play', 'Pause', 'Position', 'Cancel', 'Save video',
  'Making your video: {n}%', 'Keep this tab open until it is done.', 'Discard your edits?', 'Keep the video under {n} minutes.', 'You can join up to {n} clips.',
  'Opening the video', 'This browser cannot open {name}. Try an MP4 file.', 'This browser cannot edit videos. Use the latest Chrome, Edge or Safari.',
  'This browser cannot save sound. Use the latest Chrome or Edge, or mute the clips.', 'Could not make the video. Try again, or use a shorter one.',
  'Could not load this video. Add the file again, then edit it.',
);
const ms = table(
  'Sunting video', 'Sunting video', 'Tambah klip', 'Klip', 'Klip {n}', 'Potong', 'Mula', 'Tamat', 'Belah di sini', 'Gerakkan penunjuk masa lebih jauh ke dalam klip untuk membelahnya.',
  'Senyapkan', 'Hidupkan bunyi', 'Ke depan', 'Ke belakang', 'Buang', 'Teks', 'Tambah teks', 'Tulis teks anda', 'Teks anda', 'Saiz', 'Warna', 'Gaya', 'Garis luar', 'Kotak',
  'Dipaparkan dari', 'Seret teks pada video untuk mengalihkannya.', 'Bentuk', 'Asal', 'Penuhkan bingkai', 'Main', 'Jeda', 'Kedudukan', 'Batal', 'Simpan video',
  'Menghasilkan video anda: {n}%', 'Biarkan tab ini terbuka sehingga siap.', 'Buang suntingan anda?', 'Pastikan video kurang daripada {n} minit.', 'Anda boleh gabungkan sehingga {n} klip.',
  'Membuka video', 'Pelayar ini tidak dapat membuka {name}. Cuba fail MP4.', 'Pelayar ini tidak dapat menyunting video. Gunakan Chrome, Edge atau Safari terkini.',
  'Pelayar ini tidak dapat menyimpan bunyi. Gunakan Chrome atau Edge terkini, atau senyapkan klip.', 'Video tidak dapat dihasilkan. Cuba lagi, atau gunakan video yang lebih pendek.',
  'Video ini tidak dapat dimuatkan. Tambah fail sekali lagi, kemudian sunting.',
);
const es = table(
  'Editar video', 'Editar video', 'Añadir clip', 'Clips', 'Clip {n}', 'Recortar', 'Inicio', 'Fin', 'Dividir aquí', 'Avanza más dentro del clip para dividirlo.',
  'Silenciar', 'Activar sonido', 'Mover antes', 'Mover después', 'Quitar', 'Texto', 'Añadir texto', 'Escribe tu texto', 'Tu texto', 'Tamaño', 'Color', 'Estilo', 'Contorno', 'Recuadro',
  'Se muestra desde', 'Arrastra el texto sobre el video para moverlo.', 'Forma', 'Original', 'Llenar el cuadro', 'Reproducir', 'Pausar', 'Posición', 'Cancelar', 'Guardar video',
  'Creando tu video: {n}%', 'Deja esta pestaña abierta hasta que termine.', '¿Descartar tus cambios?', 'El video debe durar menos de {n} minutos.', 'Puedes unir hasta {n} clips.',
  'Abriendo el video', 'Este navegador no puede abrir {name}. Prueba con un archivo MP4.', 'Este navegador no puede editar videos. Usa la última versión de Chrome, Edge o Safari.',
  'Este navegador no puede guardar sonido. Usa la última versión de Chrome o Edge, o silencia los clips.', 'No se pudo crear el video. Inténtalo de nuevo o usa uno más corto.',
  'No se pudo cargar este video. Añade el archivo otra vez y edítalo.',
);
const fr = table(
  'Modifier la vidéo', 'Modifier la vidéo', 'Ajouter un clip', 'Clips', 'Clip {n}', 'Couper', 'Début', 'Fin', 'Diviser ici', 'Avancez dans le clip pour pouvoir le diviser.',
  'Couper le son', 'Remettre le son', 'Avancer', 'Reculer', 'Retirer', 'Texte', 'Ajouter un texte', 'Écrivez votre texte', 'Votre texte', 'Taille', 'Couleur', 'Style', 'Contour', 'Cadre',
  'Affiché à partir de', 'Faites glisser le texte sur la vidéo pour le déplacer.', 'Format', 'Original', 'Remplir le cadre', 'Lire', 'Pause', 'Position', 'Annuler', 'Enregistrer la vidéo',
  'Création de votre vidéo : {n} %', 'Gardez cet onglet ouvert jusqu’à la fin.', 'Abandonner vos modifications ?', 'La vidéo doit durer moins de {n} minutes.', 'Vous pouvez assembler jusqu’à {n} clips.',
  'Ouverture de la vidéo', 'Ce navigateur ne peut pas ouvrir {name}. Essayez un fichier MP4.', 'Ce navigateur ne peut pas modifier de vidéos. Utilisez la dernière version de Chrome, Edge ou Safari.',
  'Ce navigateur ne peut pas enregistrer le son. Utilisez la dernière version de Chrome ou Edge, ou coupez le son des clips.', 'Impossible de créer la vidéo. Réessayez ou utilisez une vidéo plus courte.',
  'Impossible de charger cette vidéo. Ajoutez de nouveau le fichier, puis modifiez-le.',
);
const de = table(
  'Video bearbeiten', 'Video bearbeiten', 'Clip hinzufügen', 'Clips', 'Clip {n}', 'Zuschneiden', 'Anfang', 'Ende', 'Hier teilen', 'Gehe weiter in den Clip hinein, um ihn zu teilen.',
  'Stummschalten', 'Ton einschalten', 'Nach vorn', 'Nach hinten', 'Entfernen', 'Text', 'Text hinzufügen', 'Schreibe deinen Text', 'Dein Text', 'Größe', 'Farbe', 'Stil', 'Umriss', 'Kasten',
  'Sichtbar ab', 'Ziehe den Text im Video an die gewünschte Stelle.', 'Format', 'Original', 'Bild ausfüllen', 'Abspielen', 'Pause', 'Position', 'Abbrechen', 'Video speichern',
  'Dein Video wird erstellt: {n} %', 'Lass diesen Tab offen, bis es fertig ist.', 'Änderungen verwerfen?', 'Das Video muss kürzer als {n} Minuten sein.', 'Du kannst bis zu {n} Clips verbinden.',
  'Video wird geöffnet', 'Dieser Browser kann {name} nicht öffnen. Versuche eine MP4-Datei.', 'Dieser Browser kann keine Videos bearbeiten. Nutze die neueste Version von Chrome, Edge oder Safari.',
  'Dieser Browser kann keinen Ton speichern. Nutze die neueste Version von Chrome oder Edge oder schalte die Clips stumm.', 'Das Video konnte nicht erstellt werden. Versuche es noch einmal oder nimm ein kürzeres.',
  'Dieses Video konnte nicht geladen werden. Füge die Datei noch einmal hinzu und bearbeite sie dann.',
);
const ja = table(
  '動画を編集', '動画を編集', 'クリップを追加', 'クリップ', 'クリップ{n}', 'カット', '開始', '終了', 'ここで分割', '分割するには、再生位置をクリップの内側に動かしてください。',
  'ミュート', 'ミュート解除', '前へ移動', '後ろへ移動', '削除', 'テキスト', 'テキストを追加', 'テキストを入力', 'テキスト', 'サイズ', '色', 'スタイル', '縁取り', '背景付き',
  '表示する時間', '動画の上でテキストをドラッグすると移動できます。', '形', '元のまま', '画面いっぱいに表示', '再生', '一時停止', '再生位置', 'キャンセル', '動画を保存',
  '動画を作成中：{n}%', '完了するまでこのタブを開いたままにしてください。', '編集内容を破棄しますか？', '動画は{n}分未満にしてください。', 'つなげられるクリップは{n}本までです。',
  '動画を開いています', 'このブラウザでは{name}を開けません。MP4ファイルをお試しください。', 'このブラウザでは動画を編集できません。最新のChrome、Edge、Safariをご利用ください。',
  'このブラウザでは音声を保存できません。最新のChromeかEdgeを使うか、クリップをミュートしてください。', '動画を作成できませんでした。もう一度試すか、短い動画をお使いください。',
  'この動画を読み込めませんでした。ファイルを追加し直してから編集してください。',
);
const ko = table(
  '동영상 편집', '동영상 편집', '클립 추가', '클립', '클립 {n}', '자르기', '시작', '끝', '여기서 나누기', '나누려면 재생 위치를 클립 안쪽으로 옮기세요.',
  '음소거', '음소거 해제', '앞으로 이동', '뒤로 이동', '삭제', '텍스트', '텍스트 추가', '텍스트를 입력하세요', '텍스트', '크기', '색상', '스타일', '윤곽선', '상자',
  '표시 시간', '동영상 위에서 텍스트를 끌어 옮길 수 있습니다.', '화면 비율', '원본', '화면 채우기', '재생', '일시정지', '재생 위치', '취소', '동영상 저장',
  '동영상 만드는 중: {n}%', '끝날 때까지 이 탭을 열어 두세요.', '편집 내용을 버릴까요?', '동영상은 {n}분보다 짧아야 합니다.', '클립은 {n}개까지 이을 수 있습니다.',
  '동영상 여는 중', '이 브라우저에서는 {name} 파일을 열 수 없습니다. MP4 파일을 사용해 보세요.', '이 브라우저에서는 동영상을 편집할 수 없습니다. 최신 Chrome, Edge 또는 Safari를 사용하세요.',
  '이 브라우저에서는 소리를 저장할 수 없습니다. 최신 Chrome이나 Edge를 사용하거나 클립을 음소거하세요.', '동영상을 만들지 못했습니다. 다시 시도하거나 더 짧은 동영상을 사용하세요.',
  '이 동영상을 불러오지 못했습니다. 파일을 다시 추가한 뒤 편집하세요.',
);
const zh = table(
  '编辑视频', '编辑视频', '添加片段', '片段', '片段 {n}', '剪裁', '开始', '结束', '在此处分割', '请把播放位置移到片段中间再分割。',
  '静音', '取消静音', '前移', '后移', '移除', '文字', '添加文字', '输入文字', '你的文字', '大小', '颜色', '样式', '描边', '底框',
  '显示时间', '在视频上拖动文字即可移动。', '画面比例', '原始', '填满画面', '播放', '暂停', '播放位置', '取消', '保存视频',
  '正在生成视频：{n}%', '完成前请不要关闭此标签页。', '要放弃编辑内容吗？', '视频时长请控制在 {n} 分钟以内。', '最多可以拼接 {n} 个片段。',
  '正在打开视频', '此浏览器无法打开 {name}，请尝试 MP4 文件。', '此浏览器无法编辑视频，请使用最新版 Chrome、Edge 或 Safari。',
  '此浏览器无法保存声音，请使用最新版 Chrome 或 Edge，或将片段静音。', '视频生成失败，请重试或使用更短的视频。',
  '无法加载此视频，请重新添加文件后再编辑。',
);

export const videoEditorKeys = keys;
export const videoEditorMessages: Record<Locale, Record<string, string>> = { en, ms, es, fr, de, ja, ko, zh, id, th, vi };
