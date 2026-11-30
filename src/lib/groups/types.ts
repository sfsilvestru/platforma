export interface OwnedGroup {
  group_id: string;
  kind: 'familie' | 'social';
  name: string;
  status: 'in_asteptare' | 'aprobat' | 'respins';
  is_active: boolean;
  quota_approved: number;
  quota_requested: number;
  created_members: number;
}

export interface GroupMember {
  profile_id: string;
  display_name: string;
  account_id: number;
  is_owner: boolean;
  created_by_group: boolean;
  has_own_access: boolean;
  consented: boolean;
  approved: boolean;
}
