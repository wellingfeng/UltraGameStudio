import SplitWorkspace from '@/components/split/SplitWorkspace';
import PrimaryWorkspaceContent from '@/components/split/PrimaryWorkspaceContent';
import './floatingTools.css';

export default function WorkspaceToolsLayout() {
  return <div className="ugs-workspace-tools-layout">
    <SplitWorkspace renderPrimary={(active) => <PrimaryWorkspaceContent active={active} />} />
  </div>;
}
