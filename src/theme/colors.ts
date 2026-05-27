export const Theme = {
  colors: {
    background: '#0B0C10',       // Dark obsidian
    cardBg: '#1F2833',           // Charcoal glass card
    textPrimary: '#FFFFFF',      // Crisp white
    textSecondary: '#C5C6C7',    // Cool gray
    accent: '#45A29E',           // Deep cyan
    glowCyan: '#66FCF1',         // Neon cyan glow
    glowBlue: '#2196F3',         // Neon blue
    glowGreen: '#00E676',        // Alert green for active status
    glowOrange: '#FF3D00',       // Alert orange/red for warning/alarm
    border: '#2C3539',           // Dark slate border
    muted: '#4F5D75',            // Steel gray
  },
  typography: {
    fontFamily: 'System',
    weightThin: '300' as const,
    weightRegular: '400' as const,
    weightSemiBold: '600' as const,
    weightBold: '700' as const,
    weightHeavy: '900' as const,
  },
  glassmorphism: {
    backgroundColor: 'rgba(31, 40, 51, 0.7)',
    borderColor: 'rgba(102, 252, 241, 0.15)',
    borderRadius: 16,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.44,
    shadowRadius: 10.32,
    elevation: 16,
  },
  glowShadow: (color: string) => ({
    shadowColor: color,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.6,
    shadowRadius: 12,
    elevation: 8,
  }),
};
