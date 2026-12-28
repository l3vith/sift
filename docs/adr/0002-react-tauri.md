# Share one React interface between web and Tauri 2

Use React, TypeScript, Vite and React Flow in web/. Tauri 2 packages the same built assets for desktop. This preserves the workflow editor, browser media and evidence viewer across both targets. Keep native permissions minimal and isolate platform-specific actions such as opening source URLs. The research engine remains independent of the UI. Desktop packaging adds Rust and platform build prerequisites.
