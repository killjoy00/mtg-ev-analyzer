// Compatibility route for older internal links. All privacy settings now live with email preferences.
import { Redirect } from 'expo-router';
export default function AccountPrivacyScreen() {
  return <Redirect href="/account-reminders" />;
}
