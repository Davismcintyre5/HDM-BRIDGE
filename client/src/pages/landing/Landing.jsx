import HeroSection from '../../components/landing/HeroSection';
import FeatureCards from '../../components/landing/FeatureCards';
import DeveloperSection from '../../components/landing/DeveloperSection';
import PricingSection from '../../components/landing/PricingSection';
import ChatWidget from '../../components/landing/ChatWidget';

export default function Landing() {
  return (
    <>
      <HeroSection />
      <FeatureCards />
      <DeveloperSection />
      <PricingSection />
      <ChatWidget />
    </>
  );
}