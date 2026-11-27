import { createRoot } from "react-dom/client";
import platform from "@platform";
import { AudioBox } from "../../shared/AudioBox";
import "../../shared/styles.css";

createRoot(document.getElementById("root")!).render(<AudioBox platform={platform} />);
