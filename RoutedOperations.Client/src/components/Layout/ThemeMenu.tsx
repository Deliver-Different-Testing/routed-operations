import { ActionIcon, Menu } from '@mantine/core';
import { Check, Moon, Sun, SunMoon } from 'lucide-react';
import { Icon } from '../common/icon/Icon';
import { useColorMode, type ColorModePreference } from '../../hooks/useColorMode';
import classes from './Header.module.css';

const THEME_OPTIONS: { value: ColorModePreference; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: SunMoon },
];

/** The light / dark / system picker at the right end of the app bar. */
export function ThemeMenu() {
  const { mode, preference, setPreference } = useColorMode();
  const Current = mode === 'dark' ? Moon : Sun;

  return (
    <Menu position="bottom-end" width={180}>
      <Menu.Target>
        <ActionIcon variant="subtle" size="lg" radius="xl" className={classes.growOnHover} c="inherit" aria-label="Theme">
          <Icon lucide={Current} size={18} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {THEME_OPTIONS.map(({ value, label, icon: Glyph }) => (
          <Menu.Item
            key={value}
            leftSection={<Icon lucide={Glyph} size={16} />}
            rightSection={preference === value ? <Icon lucide={Check} size={16} /> : undefined}
            onClick={() => setPreference(value)}
          >
            {label}
          </Menu.Item>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}
