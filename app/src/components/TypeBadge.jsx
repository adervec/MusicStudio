import { t } from '../i18n.js';

// i18n-keys: Song | Dialog | Upload | Sound effect
const LABEL = { music: 'Song', dialog: 'Dialog', upload: 'Upload', sfx: 'Sound effect' };
export const typeLabel = (type) => t(LABEL[type] || type || '');
// The kind of a track, in the reader's language. (Its class is `ty-…`, not the raw type: a class
// named "dialog" would pick up the modal dialog's styles.)
export default function TypeBadge({ type }) { return <span className={`badge ty-${type}`}>{typeLabel(type)}</span>; }
