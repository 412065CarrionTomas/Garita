import {
  ALLOWED_CHANNELS,
  allowedChannelSchema,
  allowedChannelsSchema,
  authMeResponseSchema,
  USER_STATUSES,
  userStatusSchema,
} from './auth';

const validProfile = {
  id: 'user-1',
  firstName: 'Ana',
  lastName: 'Guardia',
  email: 'ana@example.com',
  role: 'guard',
  status: 'active',
  company: { id: 'company-1', name: 'Seguridad Norte' },
  allowedChannels: ['mobile'],
};

describe('authMeResponseSchema', () => {
  it('acepta perfiles conformes para cada rol', () => {
    const profiles = [
      { ...validProfile, role: 'admin', allowedChannels: ['web', 'mobile'] },
      { ...validProfile, role: 'supervisor', allowedChannels: ['web', 'mobile'] },
      validProfile,
      { ...validProfile, role: 'client', allowedChannels: ['web'] },
    ];

    for (const profile of profiles)
      expect(authMeResponseSchema.safeParse(profile).success).toBe(true);
  });

  it.each([
    [{ ...validProfile, email: 'not-an-email' }],
    [{ ...validProfile, role: 'owner' }],
    [{ ...validProfile, status: 'pending' }],
    [{ ...validProfile, allowedChannels: ['desktop'] }],
    [{ ...validProfile, company: { id: 'company-1' } }],
  ])('rechaza perfiles malformados', (profile) => {
    expect(authMeResponseSchema.safeParse(profile).success).toBe(false);
  });
});

describe('estados de usuario y canales permitidos', () => {
  it('publica los estados de la cuenta de usuario y los canales de acceso', () => {
    expect(USER_STATUSES).toEqual(['invitation_pending', 'active', 'deactivated']);
    expect(ALLOWED_CHANNELS).toEqual(['web', 'mobile']);
  });

  it('acepta solo estados y canales del contrato', () => {
    expect(userStatusSchema.safeParse('deactivated').success).toBe(true);
    expect(userStatusSchema.safeParse('blocked').success).toBe(false);
    expect(allowedChannelSchema.safeParse('web').success).toBe(true);
    expect(allowedChannelSchema.safeParse('desktop').success).toBe(false);
    expect(allowedChannelsSchema.safeParse(['web', 'mobile']).success).toBe(true);
    expect(allowedChannelsSchema.safeParse(['web', 'tablet']).success).toBe(false);
  });

  it('acepta el perfil con el estado de la cuenta y el aviso legal opcionales', () => {
    const parsed = authMeResponseSchema.parse({
      ...validProfile,
      company: { ...validProfile.company, accountStatus: 'grace' },
      legalAcceptanceRequired: true,
    });
    expect(parsed.company.accountStatus).toBe('grace');
    expect(parsed.legalAcceptanceRequired).toBe(true);
    expect(
      authMeResponseSchema.safeParse({
        ...validProfile,
        company: { ...validProfile.company, accountStatus: 'pausada' },
      }).success,
    ).toBe(false);
  });
});
