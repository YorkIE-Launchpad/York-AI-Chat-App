import { PermissionDialog } from './PermissionDialog';
import { SudoPasswordDialog } from './SudoPasswordDialog';
import { usePendingDialogs } from '../store/selectors';

/** Interactive prompts shared by the main app and chat pop-outs. */
export function ChatSessionDialogs() {
  const { pendingPermission, pendingSudoPassword } = usePendingDialogs();
  return (
    <>
      {pendingPermission ? (
        <PermissionDialog key={pendingPermission.toolUseId} permission={pendingPermission} />
      ) : null}
      {pendingSudoPassword ? <SudoPasswordDialog request={pendingSudoPassword} /> : null}
    </>
  );
}
