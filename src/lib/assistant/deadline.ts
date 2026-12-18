// Approval and execution each get a separate ten-minute window.
export function actionDeadline() {
  return new Date(Date.now() + 10 * 60 * 1000);
}
