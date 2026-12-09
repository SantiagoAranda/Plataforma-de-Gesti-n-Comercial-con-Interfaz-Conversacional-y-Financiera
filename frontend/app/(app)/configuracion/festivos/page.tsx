import { redirect } from "next/navigation";

// F1.7-B: holidays are managed only from the service form (Mi Negocio); the old admin page is gone.
export default function FestivosPage() {
  redirect("/mi-negocio");
}
