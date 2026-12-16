import { Moon, Sun } from "lucide-react";
import { useState } from "react";

type Theme = "dark" | "light";

const themeStorageKey = "movi4u-theme";

function readTheme(): Theme {
  const savedTheme = window.localStorage.getItem(themeStorageKey);
  const theme = savedTheme === "light" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  return theme;
}

export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>(readTheme);
  const nextTheme = theme === "dark" ? "light" : "dark";
  const Icon = theme === "dark" ? Sun : Moon;

  function toggleTheme() {
    document.documentElement.dataset.theme = nextTheme;
    window.localStorage.setItem(themeStorageKey, nextTheme);
    setTheme(nextTheme);
  }

  return (
    <button
      className="theme-toggle"
      type="button"
      onClick={toggleTheme}
      aria-label={`Switch to ${nextTheme} theme`}
      aria-pressed={theme === "light"}
      title={`Switch to ${nextTheme} theme`}
    >
      <Icon size={16} aria-hidden="true" />
      <span>{nextTheme === "light" ? "Light" : "Dark"}</span>
    </button>
  );
}
