import { useMantineTheme } from '@mantine/core';
import dfrntLogoDark from '../../assets/DFRNT_HorizLogo_RGB_dark.png';
import dfrntLogoLight from '../../assets/DFRNT_HorizLogo_RGB_light.png';
import { inkReadsOnFill } from '../../styles/appearance';

/** App bar logo: the dark wordmark on a light bar, the reversed one on a dark bar. */
export function BrandLogo() {
  const { other } = useMantineTheme();
  const lightBar = inkReadsOnFill(other.shell.appBar);
  return <img src={lightBar ? dfrntLogoLight : dfrntLogoDark} alt="DFRNT" style={{ height: 26, display: 'block' }} />;
}
