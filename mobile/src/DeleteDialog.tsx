import { Trash2 } from 'lucide-react-native';
import { Button, Label } from './components';
import { Dialog } from './Sheet';
import type { Room } from './useRoom';

/** `everything` closes an open room too; deleting only the search leaves it to its members. */
export function DeleteDialog({ visible, everything = false, room: { room }, onClose, onDelete }: { visible: boolean; everything?: boolean; room: Room; onClose: () => void; onDelete: () => void }) {
  return <Dialog visible={visible} title="Buluşma verileri silinsin mi?" onClose={onClose} footer={<Button label="Verileri sil" icon={Trash2} tone="danger" onPress={onDelete} />}>
    <Label>Kişi konumları, tercihler ve sonuçlar bu cihazdan temizlenecek. Sunucudaki arama da silinecek.</Label>
    {room ? <Label>{everything ? `Açık odanız kapatılacak ve üyelerin konumları silinecek.${room.saved ? ' Oda kaydı durur; onu oda listesinden silebilirsiniz.' : ''}` : 'Odadaki kişiler ve konumları odada kalır; silmek için odayı kapatın.'}</Label> : null}
  </Dialog>;
}
