import { useLocation } from 'react-router';
import AssistantWidget from './AssistantWidget';

/** Mounted once at the app root. Tells Auto-mate which page the user is on; the widget hides itself unless the server says it is enabled. */
export function AssistantMount() {
  const { pathname } = useLocation();
  return <AssistantWidget pageContext={`Routed Operations page ${pathname}`} />;
}
