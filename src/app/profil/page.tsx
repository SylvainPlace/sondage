import AlumniPage from "@/components/navigation/AlumniPage";
import DeletionPanel from "@/features/deletion/DeletionPanel";
import ProfileEditor from "@/features/profile/ProfileEditor";

export default function ProfilePage() {
  return (
    <AlumniPage section="profile" title="Mon profil" narrow>
      <ProfileEditor />
      <DeletionPanel />
    </AlumniPage>
  );
}
