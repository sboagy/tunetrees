/**
 * Avatar Settings Page
 *
 * Shows built-in avatars and account-specific upload controls.
 */

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AvatarPicker } from "@/components/user-settings/AvatarPicker";
import { useAuth } from "@/lib/auth/AuthContext";

export default function AvatarSettings() {
  const auth = useAuth();
  return (
    <div class="mx-auto max-w-2xl space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Profile Avatar</CardTitle>
          <CardDescription>
            {auth.user() && !auth.isAnonymous()
              ? "Choose a predefined avatar or upload your own custom image"
              : "Choose a predefined avatar for your profile."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <AvatarPicker />
        </CardContent>
      </Card>
    </div>
  );
}
