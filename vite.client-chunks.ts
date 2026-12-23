// Keep the shared runtimes cacheable across pages and desktop windows.
// List React first so shared CommonJS helpers don't force the player onto login pages.
export const clientChunks = {
  react: ['react', 'react-dom/client'],
  lottie: ['lottie-web'],
  vision: ['@mediapipe/tasks-vision'],
  validation: ['zod'],
};
