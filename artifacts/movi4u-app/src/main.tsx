import { createRoot } from "react-dom/client";
import App from "./App";
import AuthBar from "./components/AuthBar";
import "./index.css";

createRoot(document.getElementById("root")!).render(
  <>
    <AuthBar />
    <App />
  </>,
);
