import AlumniPage from "@/components/navigation/AlumniPage";
import IdeasBoard from "@/features/ideas/IdeasBoard";

export default function IdeasPage() {
  return (
    <AlumniPage section="ideas" title="Idées des alumni">
      <IdeasBoard />
    </AlumniPage>
  );
}
