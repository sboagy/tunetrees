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

export default function AvatarSettings() {
  return (
    <div class="mx-auto max-w-2xl space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Profile Avatar</CardTitle>
          <CardDescription>Choose an image for your profile.</CardDescription>
        </CardHeader>
        <CardContent>
          <AvatarPicker />
        </CardContent>
      </Card>
    </div>
  );
}
